"""Durable original images, inspection annotations, and event associations."""
import hashlib
import itertools
import os
import re
import sqlite3
import tempfile
import threading
import uuid
from contextlib import closing, contextmanager, suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path

from robot_gateway import Capture, RobotConfig, utc_now

EVIDENCE_ID = re.compile(r'EV-[0-9A-F]{32}\Z')
CATEGORIES = {
    'lining_crack': '衬砌裂缝', 'water_leak': '渗漏水', 'lining_damage': '衬砌破损',
    'road_obstacle': '路面障碍物', 'fire_facility': '消防设施异常', 'lighting': '照明设施异常',
    'evacuation_passage': '疏散通道异常',
    'environment_anomaly': '环境异常',
    'equipment_overtemperature': '设备温度异常',
    'electrical_anomaly': '电气异常',
    'meter_reading_anomaly': '仪表读数异常',
    'indicator_anomaly': '机柜指示灯异常',
    'other': '其他异常',
}
RISKS = {'unassessed': '未评估', 'low': '低', 'medium': '中', 'high': '高'}
SCHEMA_PATH = Path(__file__).with_name('evidence_schema.sql')
SELECT = """
    SELECT evidence.*, evidence_events.id AS event_id, evidence_events.reported_at,
           evidence_events.rowid AS event_cursor,
           EXISTS(SELECT 1 FROM mission_evidence_v1 me WHERE me.evidence_id=evidence.evidence_id) AS managed
    FROM evidence LEFT JOIN evidence_events USING (evidence_id)
"""
FIELD_SIZES = {
    'mission_id': 100, 'inspection_point_id': 100, 'category': 32,
    'description': 800, 'risk_level': 16, 'reported_by': 64,
}


class InvalidAnnotation(ValueError):
    """A public validation message about an annotation field."""


class InvalidEvidence(ValueError):
    """The provided photos cannot be attached to this decision."""


class EvidenceConflict(Exception):
    pass


class EvidenceImageError(OSError):
    pass


def validate_annotation(payload, *, report=False):
    if payload.keys() - FIELD_SIZES.keys():
        raise InvalidAnnotation('存在未知的证据登记字段')
    data = {}
    for key, value in payload.items():
        if value is not None:
            if not isinstance(value, str) or len(value) > FIELD_SIZES[key]:
                raise InvalidAnnotation(f'{key} 必须为不超过 {FIELD_SIZES[key]} 字符的文本')
            try:
                value.encode('utf-8')
            except UnicodeError:
                raise InvalidAnnotation('登记文本编码无效') from None
            value = value.strip()
        data[key] = (value or '') if key == 'description' else (value or None)
    if data.get('category') is not None and data['category'] not in CATEGORIES:
        raise InvalidAnnotation('请选择有效的异常类别')
    if data.get('risk_level') is not None and data['risk_level'] not in RISKS:
        raise InvalidAnnotation('请选择有效的初步风险等级')
    if report and not all(data.get(field) for field in ('inspection_point_id', 'category', 'description', 'risk_level')):
        raise InvalidAnnotation('上报前需填写巡检点位、异常类别、异常描述和初步风险等级')
    return data


class EvidenceStore:
    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()
        self.database = self.root / 'evidence.sqlite3'
        self._init_lock = threading.Lock()
        self.mission_camera_lock = threading.Lock()
        self._initialized = False

    def _initialize(self):
        with self._init_lock:
            if self._initialized:
                return
            self.root.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(self.database)) as db:
                db.executescript(SCHEMA_PATH.read_text(encoding='utf-8'))
                db.executescript((SCHEMA_PATH.parent / 'roadwatch_missions/schema.sql').read_text(encoding='utf-8'))
            self._initialized = True

    @contextmanager
    def _db(self, *, write=False):
        if not write and not self.database.exists():
            yield None
            return
        self._initialize()
        with closing(sqlite3.connect(self.database, isolation_level=None)) as db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys = ON')
            if write:
                db.execute('BEGIN IMMEDIATE')
            with db:
                yield db

    def _path(self, relative):
        path = (self.root / relative).resolve()
        if not path.is_relative_to(self.root):
            raise OSError('evidence path escaped the configured directory')
        return path

    def _save_file(self, robot_id: str, capture: Capture) -> str:
        stamp = datetime.fromisoformat(capture.received_at.replace('Z', '+00:00'))
        relative = Path(robot_id) / stamp.strftime('%Y-%m-%d')
        directory = self._path(relative)
        directory.mkdir(parents=True, exist_ok=True)
        stem = stamp.strftime('%Y-%m-%d-%H-%M-%S')
        extension = '.jpg' if capture.mime == 'image/jpeg' else '.png'
        temp = dest = None
        try:
            with tempfile.NamedTemporaryFile(dir=directory, prefix='.capture-', delete=False) as output:
                temp = Path(output.name)
                output.write(capture.data)
                output.flush()
                os.fsync(output.fileno())
            for index in itertools.count():
                suffix = f'_{index:02d}' if index else ''
                name = stem + suffix + extension
                try:
                    os.link(temp, directory / name)
                    dest = directory / name
                    break
                except FileExistsError:
                    continue
            if hasattr(os, 'O_DIRECTORY'):
                fd = os.open(directory, os.O_DIRECTORY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            return (relative / name).as_posix()
        except OSError:
            if dest is not None:
                with suppress(OSError):
                    dest.unlink()
            raise
        finally:
            if temp is not None:
                with suppress(OSError):
                    temp.unlink()

    @staticmethod
    def _record(row):
        if row is None:
            return None
        result = dict(row)
        result.pop('event_cursor')
        if result.pop('managed'):
            result['managed'] = True
        result['status'] = 'reported' if result['event_id'] else 'captured'
        result['image_url'] = '/api/evidence/' + result['evidence_id'] + '/image'
        return result

    @staticmethod
    def _find(db, evidence_id):
        return db.execute(SELECT + ' WHERE evidence.evidence_id = ?', (evidence_id,)).fetchone()

    @contextmanager
    def recording(self):
        # Keep the file only if both the original and all associations commit.
        files = []
        try:
            with self._db(write=True) as db:
                yield db, files
        except BaseException:
            for relative in files:
                with suppress(OSError):
                    self._path(relative).unlink()
            raise

    def capture(self, config: RobotConfig, capture: Capture):
        with self.recording() as (db, files):
            return self.insert_capture(db, files, config, capture)

    def insert_capture(self, db, files, config, capture):
        if capture.source_capture_time is not None:
            from roadwatch_time import timestamp
            timestamp(capture.source_capture_time)
        evidence_id = 'EV-' + uuid.uuid4().hex.upper()
        origin = 'mock_robot' if config.source == 'mock' else 'real_robot'
        digest = hashlib.sha256(capture.data).hexdigest()
        relative = self._save_file(config.robot_id, capture)
        files.append(relative)
        db.execute("""
            INSERT INTO evidence (
                evidence_id, robot_id, source_type, source_topic, capture_requested_at,
                received_at, mime_type, file_size, sha256, file_path, source_capture_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (evidence_id, config.robot_id, origin, capture.topic, capture.requested_at,
              capture.received_at, capture.mime, len(capture.data), digest, relative, capture.source_capture_time))
        return self._record(self._find(db, evidence_id))

    def save_spatial(self, record, association):
        with self._db(write=True) as db:
            self._read_original(record)
            db.execute("""
                INSERT INTO evidence_spatial_v1 (
                    evidence_id, robot_id, dataset_id, sha256, catalog_version, map_version,
                    registration_revision, registration_provenance, source, frame, clock,
                    acquisition_time, pose_time, uncertainty_m, method, x, y, yaw
                ) VALUES (
                    :evidence_id, :robot_id, :dataset_id, :sha256, :catalog_version, :map_version,
                    :registration_revision, :registration_provenance, :source, :frame, :clock,
                    :acquisition_time, :pose_time, :uncertainty_m, :method, :x, :y, :yaw
                ) ON CONFLICT DO NOTHING
            """, dict(association, evidence_id=record['evidence_id'], robot_id=record['robot_id']))

    def spatial_association(self, evidence_id, pin):
        with self._db() as db:
            if db is None:
                return None
            row = db.execute("""
                SELECT * FROM evidence_spatial_v1 WHERE evidence_id=:id AND sha256=:sha256
                AND catalog_version=:catalog_version AND registration_revision=:registration_revision
            """, dict(pin, id=evidence_id)).fetchone()
            return dict(row) if row else None

    def incident_record(self, event_id):
        with self._db() as db:
            if db is None:
                return None
            return self._record(db.execute(SELECT + ' WHERE evidence_events.id=?', (event_id,)).fetchone())

    def history_counts(self, event_id):
        """Only UTC day totals leave the store. Report timestamps use fixed-width UTC milliseconds."""
        with self._db() as db:
            current = db.execute(
                'SELECT reported_at, inspection_point_id, source_type FROM evidence_events '
                'JOIN evidence USING(evidence_id) WHERE id=? AND NOT EXISTS '
                '(SELECT 1 FROM mission_evidence_v1 me WHERE me.evidence_id=evidence.evidence_id)', (event_id,)
            ).fetchone()
            if not current or not current['inspection_point_id']:
                raise ValueError('Missing inspection point')
            end = datetime.fromisoformat(current['reported_at'].replace('Z', '+00:00')).astimezone(timezone.utc)
            start = (end - timedelta(days=30)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            return dict(db.execute("""
                SELECT substr(reported_at,1,10), count(*) FROM evidence_events
                JOIN evidence USING(evidence_id)
                WHERE inspection_point_id=? AND source_type=? AND id<>?
                  AND NOT EXISTS (SELECT 1 FROM mission_evidence_v1 me WHERE me.evidence_id=evidence.evidence_id)
                  AND reported_at>=? AND reported_at<?
                GROUP BY 1 ORDER BY 1
            """, (current['inspection_point_id'], current['source_type'], event_id, start, current['reported_at'])))

    def related_ids(self, event_id):
        with self._db() as db:
            return [r[0] for r in db.execute(
                'SELECT evidence_id FROM evidence_followups WHERE event_id=? ORDER BY rowid', (event_id,)
            )] if db is not None else []

    def attach(self, db, event_id, refs, *, after, maximum):
        """Join the caller's operation transaction so an accepted action owns its captures."""
        self._initialize()
        db.execute('ATTACH DATABASE ? AS captures', (str(self.database),))
        original = db.execute(SELECT + ' WHERE evidence_events.id=?', (event_id,)).fetchone()
        if not original:
            raise InvalidEvidence('未知事件')
        count = db.execute('SELECT count(*) FROM captures.evidence_followups WHERE event_id=?',
                           (event_id,)).fetchone()[0]
        if count + len(refs) + 1 > maximum:
            raise InvalidEvidence('事件证据数量超限')
        for ref in refs:
            row = self._find(db, ref)
            if (not row or row['event_id'] or row['managed'] != original['managed']
                    or row['capture_requested_at'] < after or
                    any(row[k] != original[k] for k in
                        ('robot_id', 'mission_id', 'inspection_point_id', 'source_type'))):
                raise InvalidEvidence('回传证据须为本次操作后同机器人、任务和点位的新抓拍')
            if row['managed'] and not db.execute('''
                SELECT 1 FROM captures.mission_evidence_v1 WHERE evidence_id=? AND feedback_for=?
                    AND purpose='feedback' AND sha256=?
            ''', (ref, event_id, row['sha256'])).fetchone():
                raise InvalidEvidence('回传照片未绑定此任务事件')
            if row['managed'] and db.execute(
                    'SELECT 1 FROM mission_assessments_v1 WHERE event_id=?', (event_id,)).fetchone():
                if row['sha256'] == original['sha256'] or db.execute(
                        'SELECT 1 FROM evidence_followups JOIN evidence USING(evidence_id) '
                        'WHERE event_id=? AND sha256=?', (event_id, row['sha256'])).fetchone():
                    raise InvalidEvidence('复拍内容与已有证据相同')
            self._read_original(row)
            if db.execute('SELECT 1 FROM captures.evidence_followups WHERE evidence_id=?', (ref,)).fetchone():
                raise InvalidEvidence('回传证据已有关联，请提供新的抓拍')
            db.execute('INSERT INTO captures.evidence_followups VALUES (?,?)', (ref, event_id))

    def list(self, limit, offset):
        with self._db() as db:
            if db is None:
                return []
            rows = db.execute(SELECT + ' WHERE NOT managed ORDER BY received_at DESC, evidence_id DESC LIMIT ? OFFSET ?',
                              (limit, offset))
            return [self._record(row) for row in rows]

    def get(self, evidence_id, *, authorized=True):
        with self._db() as db:
            row = self._find(db, evidence_id) if db is not None else None
            return self._record(row) if row and (authorized or not row['managed']) else None

    def read_image(self, evidence_id, *, authorized=True):
        record = self.get(evidence_id, authorized=authorized)
        if record is None:
            return None
        return record['mime_type'], self._read_original(record)

    def _read_original(self, record):
        try:
            with self._path(record['file_path']).open('rb') as image:
                data = image.read(record['file_size'] + 1)
        except FileNotFoundError as exc:
            raise EvidenceImageError('证据原图缺失，请恢复文件或重新抓拍') from exc
        if len(data) != record['file_size'] or hashlib.sha256(data).hexdigest() != record['sha256']:
            raise EvidenceImageError('证据原图校验失败，请恢复文件或重新抓拍')
        return data

    @staticmethod
    def _annotate(db, evidence_id, values, current):
        updated = {key: values.get(key, current[key]) for key in FIELD_SIZES}
        db.execute("""
            UPDATE evidence SET mission_id = ?, inspection_point_id = ?, category = ?,
                description = ?, risk_level = ?, reported_by = ?, location_source = ?
            WHERE evidence_id = ?
        """, (*updated.values(), 'manual' if updated['inspection_point_id'] else None, evidence_id))

    def annotate(self, evidence_id, values, *, authorized=True):
        with self._db(write=True) as db:
            row = self._find(db, evidence_id)
            if row is None or (row['managed'] and not authorized):
                return None
            if row['managed']:
                raise EvidenceConflict('任务证据只能通过巡检任务登记')
            if db.execute('SELECT 1 FROM evidence_followups WHERE evidence_id=?', (evidence_id,)).fetchone():
                raise EvidenceConflict('证据已作为事件补证锁定')
            if row['event_id']:
                raise EvidenceConflict('证据已关联事件，登记内容已锁定')
            self._annotate(db, evidence_id, values, row)
            return self._record(self._find(db, evidence_id))

    @staticmethod
    def _event(record):
        return {
            'id': record['event_id'], 'evidence_id': record['evidence_id'], 'source': record['robot_id'],
            'source_type': record['source_type'], 'location': record['inspection_point_id'],
            'title': CATEGORIES[record['category']] + ' · 人工上报', 'time': record['reported_at'],
            'image_url': record['image_url'], 'received_at': record['received_at'],
            'description': record['description'], 'mission_id': record['mission_id'],
            'category': record['category'], 'category_label': CATEGORIES[record['category']],
            'risk_level': record['risk_level'], 'risk_label': RISKS[record['risk_level']],
            'reported_by': record['reported_by'], 'location_source': record['location_source'],
            'status': 'pending_review',
        }

    def report(self, evidence_id, values, *, authorized=True):
        with self._db(write=True) as db:
            row = self._find(db, evidence_id)
            if row is None or (row['managed'] and not authorized):
                return None, False
            if row['managed']:
                raise EvidenceConflict('任务证据只能通过巡检任务登记')
            if db.execute('SELECT 1 FROM evidence_followups WHERE evidence_id=?', (evidence_id,)).fetchone():
                raise EvidenceConflict('证据已作为事件补证锁定')
            if row['event_id']:
                if any(row[key] != value for key, value in values.items()):
                    raise EvidenceConflict('该证据已用其他登记内容上报')
                return self._event(self._record(row)), False
            self._read_original(row)
            self._annotate(db, evidence_id, values, row)
            db.execute('INSERT INTO evidence_events VALUES (?, ?, ?)',
                       ('EVT-API-' + uuid.uuid4().hex[:12].upper(), evidence_id, utc_now()))
            return self._event(self._record(self._find(db, evidence_id))), True

    def events(self):
        with self._db() as db:
            if db is None:
                return []
            rows = db.execute(SELECT + ' WHERE NOT managed AND evidence_events.id IS NOT NULL ORDER BY reported_at, event_id')
            return [self._event(self._record(row)) for row in rows]

    def event_page(self, after, limit):
        with self._db() as db:
            if db is None:
                return [], after, False
            # Event rows are append-only. Their rowids already exist in V0.3 databases.
            # Read the page and high-water mark from the same snapshot so a
            # concurrent public event cannot be skipped behind a managed tail.
            db.execute('BEGIN')
            rows = db.execute(SELECT + ' WHERE NOT managed AND evidence_events.rowid > ? ORDER BY evidence_events.rowid LIMIT ?',
                              (after, limit + 1)).fetchall()
            page = rows[:limit]
            more = len(rows) > limit
            if more:
                next_cursor = page[-1]['event_cursor']
            else:
                last = db.execute('SELECT max(rowid) FROM evidence_events').fetchone()[0]
                next_cursor = max(after, last or 0)
            return [self._event(self._record(row)) for row in page], next_cursor, more
