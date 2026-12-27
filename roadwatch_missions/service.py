"""Transactional lifecycle, explicit observation, capture and incident commands."""
import json
from contextlib import nullcontext
from pathlib import Path
from uuid import uuid4

from evidence_store import CATEGORIES, RISKS
from roadwatch_time import utc_now
from robot_gateway import Camera
from roadwatch_spatial.exercise import VERSION as EXERCISE
from . import reports
from .operations import journal
from .store import (MODES, InvalidRequest, OPERATOR, VERSION, Conflict, binding, canonical, catalog, coverage,
                    fields, follow_ups, get, identifier, identifiers, link, rows, target, text, timestamp)


class Missions:
    def __init__(self, evidence, settings, robot: Camera | None = None, operations=None, clock=utc_now, *,
                 knowledge=None, exercise_close=None):
        self.exercise_close = exercise_close
        self.knowledge = knowledge
        self.store = evidence
        self.settings = settings
        self.robot = robot
        self.operations = operations or Path(settings['storage.swarm_dir']) / 'operations.sqlite3'
        self.clock = clock

    def read(self, mid=None, resource='', **params):
        if resource == 'catalog':
            fields(params, 'mode')
            return dict(version=VERSION, targets=list(catalog(params.get('mode', 'exercise')).values()),
                        categories=CATEGORIES, risks=RISKS)
        if resource != 'history':
            fields(params)
        with journal(self.operations) if mid and resource != 'report' else nullcontext() as ops, self.store._db() as db:
            if db:
                db.execute('BEGIN')
            if resource == 'follow-ups':
                return {'follow_ups': follow_ups(db, outstanding=True)}
            if not mid:
                missions = rows(db, 'SELECT * FROM missions_v1 ORDER BY rowid DESC')
                for mission in missions:
                    mission['coverage'] = coverage(db, mission['mission_id'])
                return {'missions': missions}
            mission = get(db, mid)
            if resource == 'report':
                return reports.report(db, mid)
            if resource == 'history':
                from .history import history
                from .experience import precedents
                result = history(db, ops, self.store, self.settings, mission, params, self.clock())
                result['precedents'] = precedents(db, ops, self.store, self.knowledge, mission, result['observation_id'])
                return result
            return reports.detail(db, ops, mission, self.store, self.settings)

    def mutate(self, resource, mid, data):
        aid = text(data.get('action_id'))
        expected = data.get('expected_revision')
        if type(expected) is not int or expected < 0:
            raise InvalidRequest('请提供有效的任务版本')
        request = canonical([resource, mid, data])
        request.encode('utf8')
        body = {k: v for k, v in data.items() if k not in ('action_id', 'expected_revision')}
        if resource == 'follow-ups':
            mid = text(body.pop('mission_id', None))
        if resource == 'captures':
            # Serialize requests to the single camera, not unrelated evidence writes.
            # A competing observation or closure can win while the bridge is slow.
            with self.store.mission_camera_lock:
                with self.store._db() as db:
                    if db and (receipt := self._retry(db, aid, request)):
                        return receipt
                    mission = get(db, mid)
                    if mission['revision'] != expected:
                        raise Conflict('任务版本已变化，请刷新', 'REVISION_CONFLICT')
                    self._capture_scope(db, mission, body)
                photo = self.robot.capture()
                if len(photo.data) > self.settings['evidence.max_image_bytes']:
                    raise InvalidRequest('抓拍图像超过证据大小限制', 'BODY_SIZE_INVALID')
                return self._commit(resource, mid, body, aid, expected, request, photo)
        return self._commit(resource, mid, body, aid, expected, request)

    @staticmethod
    def _retry(db, aid, request):
        old = db.execute('SELECT request,response FROM mission_audit_v1 WHERE action_id=?', (aid,)).fetchone()
        if old:
            if old['request'] != request:
                raise Conflict('操作编号已用于其他请求', 'ACTION_ID_CONFLICT')
            return json.loads(old['response'])

    def _commit(self, resource, mid, body, aid, expected, request, photo=None):
        closing = resource == 'actions' and body.get('action') in ('close', 'choose_lesson')
        with (journal(self.operations, serialize=True) if closing else nullcontext()) as ops, \
                self.store.recording() as (db, files):
            if receipt := self._retry(db, aid, request):
                return receipt
            now = self.clock()
            if resource == 'create':
                fields(body, 'title', 'mode', 'targets', 'follow_up_ids')
                if expected != 0:
                    raise Conflict('新任务的预期版本须为 0', 'REVISION_CONFLICT')
                mode = body.get('mode')
                if mode not in MODES:
                    raise InvalidRequest('请选择巡检模式')
                mid = identifier('MIS')
                db.execute("""
                    INSERT INTO missions_v1(mission_id,title,mode,catalog_version,status,created_at,operator,revision)
                    VALUES (?,?,?,?,'planned',?,?,1)
                """, (mid, text(body.get('title')), mode, VERSION, now, OPERATOR))
            mission = get(db, mid)
            if resource != 'create' and mission['revision'] != expected:
                raise Conflict('任务版本已变化，请刷新', 'REVISION_CONFLICT')
            mission['revision'] = expected + 1
            result = {}
            if resource == 'create':
                self._plan(db, mission, body, now)
            elif resource == 'actions':
                result = self._action(db, ops, mission, body, now)
            elif resource == 'follow-ups':
                fields(body, 'action', 'follow_up_id', 'observation_id', 'outcome')
                if body.get('action') == 'review':
                    link(db, mission, body.get('follow_up_id'), now, outcome=text(body.get('outcome'), 800),
                         observation=body.get('observation_id'))
                elif body.get('action') == 'associate':
                    fields(body, 'action', 'follow_up_id')
                    link(db, mission, body.get('follow_up_id'), now)
                else:
                    raise InvalidRequest('复检操作无效')
                result = {'follow_up_id': body['follow_up_id']}
            elif resource == 'captures':
                result = self._capture(db, files, mission, body, photo)
            elif mission['status'] != 'active':
                raise Conflict('仅执行中的任务可登记观察和事件')
            elif resource == 'observations':
                result = self._observe(db, mission, body, now)
            elif resource == 'incidents':
                result = self._incident(db, mission, body, now)
            else:
                raise InvalidRequest('未知任务操作')
            return self.record_action(db, mission, now, result, aid, expected, request, body.get('action', resource))

    @staticmethod
    def record_action(db, mission, now, result, aid, expected, request, transition):
        mid = mission['mission_id']
        db.execute("""
            UPDATE missions_v1 SET title=:title,status=:status,activated_at=:activated_at,
            ended_at=:ended_at,revision=:revision WHERE mission_id=:mission_id
        """, mission)
        result.update(mission_id=mid, revision=mission['revision'], status=mission['status'],
                      coverage=coverage(db, mid))
        db.execute('INSERT INTO mission_audit_v1 VALUES (?,?,?,?,?,?,?,?)',
                   (aid, mid, OPERATOR, now, mission['revision'], transition,
                    request, canonical(result)))
        return result

    @staticmethod
    def _plan(db, mission, body, now):
        items = body.get('targets')
        if not isinstance(items, list) or not items or len(items) > len(catalog(mission['mode'])):
            raise InvalidRequest('请选取至少一个不重复的目录目标')
        mid = mission['mission_id']
        # A planned mission has no observations or captures. Reconcile selected
        # requirements in the same transaction as the new denominator.
        prior = rows(db, 'SELECT * FROM mission_links_v1 WHERE mission_id=?', (mid,))
        db.execute('DELETE FROM mission_links_v1 WHERE mission_id=?', (mid,))
        db.execute('DELETE FROM mission_targets_v1 WHERE mission_id=?', (mid,))
        seen = set()
        for seq, item in enumerate(items, 1):
            fields(item, 'target_id', 'requirement')
            key = text(item.get('target_id'))
            if key in seen:
                raise InvalidRequest('巡检目标重复')
            seen.add(key)
            db.execute('INSERT INTO mission_targets_v1 VALUES (?,?,?,?,?)',
                       (mid, key, target(mission, key)['name'], seq, text(item.get('requirement'), 300)))
        old = {r['follow_up_id']: r for r in prior}
        for fid in identifiers(body.get('follow_up_ids', list(old))):
            if fid in old and old[fid]['target_id'] in seen:
                db.execute('INSERT INTO mission_links_v1 VALUES (:follow_up_id,:mission_id,:target_id,:linked_at)',
                           old[fid])
            else:
                link(db, mission, fid, now)

    def _action(self, db, ops, mission, body, now):
        action = body.get('action')
        if mission['status'] == 'planned' and action in ('activate', 'cancel', 'edit'):
            if action == 'edit' and (mission['catalog_version'] == EXERCISE or
                    (self.exercise_close and db.execute('SELECT 1 FROM next_instances WHERE mission_id=?',
                                                        (mission['mission_id'],)).fetchone())):
                raise Conflict('周期实例已固定，请修订未来计划')
            if action == 'edit':
                fields(body, 'action', 'title', 'targets', 'follow_up_ids')
                mission['title'] = text(body.get('title', mission['title']))
                self._plan(db, mission, body, now)
            else:
                fields(body, 'action')
                if action == 'activate':
                    if mission['catalog_version'] not in (VERSION, EXERCISE):
                        raise Conflict('巡检目录已更新，请重新计划', 'REVISION_CONFLICT')
                    mission.update(status='active', activated_at=now)
                else:
                    mission.update(status='cancelled', ended_at=now)
            return {}
        if mission['status'] == 'active' and action == 'choose_lesson':
            from .experience import choose
            return choose(db, ops, self.store, self.knowledge, mission, body, now)
        if mission['status'] == 'active' and action == 'close':
            fields(body, 'action', 'reason')
            mission.update(status='closed', ended_at=now)
            special = mission['catalog_version'] == EXERCISE
            if special and not self.exercise_close:
                raise Conflict('请启用演练服务后结束该模板任务')
            return reports.close(db, ops, mission, self.store, self.settings, body.get('reason'),
                                 missing_checks=self.exercise_close if special else None)
        raise Conflict('当前任务状态不允许此操作')

    @staticmethod
    def _ensure_target(db, mission, body):
        key = text(body.get('target_id'))
        name = target(mission, key)['name']
        db.execute('INSERT INTO mission_targets_v1 VALUES (?,?,?,NULL,NULL) ON CONFLICT DO NOTHING',
                   (mission['mission_id'], key, name))
        return key

    def _capture_scope(self, db, mission, body):
        fields(body, 'target_id', 'event_id')
        mid, key = mission['mission_id'], target(mission, body.get('target_id'))['target_id']
        feedback = body.get('event_id')
        if mission['status'] != 'active' and not (mission['status'] == 'closed' and feedback):
            raise Conflict('任务结束后仅允许关联事件补拍')
        oid = None
        if feedback is not None:
            original = binding(db, text(feedback))
            if not original or original['mission_id'] != mid or original['target_id'] != key:
                raise InvalidRequest('补拍事件与巡检目标不符', 'INVALID_EVIDENCE')
            oid = original['observation_id']
        config = self.robot.config
        if (config.source == 'mock') != (mission['mode'] == 'exercise'):
            raise Conflict('相机来源与巡检模式不符', 'INVALID_EVIDENCE')
        return oid

    def _capture(self, db, files, mission, body, photo):
        oid = self._capture_scope(db, mission, body)
        mid, key = mission['mission_id'], self._ensure_target(db, mission, body)
        feedback = body.get('event_id')
        record = self.store.insert_capture(db, files, self.robot.config, photo)
        ref = record['evidence_id']
        self.store._annotate(db, ref, dict(mission_id=mid, inspection_point_id=key), record)
        db.execute('INSERT INTO mission_evidence_v1 VALUES (?,?,?,?,?,?,?)',
                   (ref, mid, key, oid, record['sha256'], 'feedback' if feedback else 'observation', feedback))
        return dict(evidence_id=ref, sha256=record['sha256'], image_url=record['image_url'])

    def _observe(self, db, mission, body, now):
        fields(body, 'target_id', 'observed_at', 'note', 'result', 'category', 'supersedes', 'evidence_ids')
        mid, key = mission['mission_id'], self._ensure_target(db, mission, body)
        observed = timestamp(body.get('observed_at'))
        result, category = body.get('result'), body.get('category')
        if (observed > now or result not in ('normal', 'abnormal')
                or (result == 'abnormal' and (not isinstance(category, str) or category not in CATEGORIES))
                or (result == 'normal' and category is not None)):
            raise InvalidRequest('观察时间、结果或异常类别无效')
        prior = body.get('supersedes')
        if prior is not None and not db.execute("""
            SELECT 1 FROM mission_observations_v1 WHERE mission_id=? AND target_id=? AND observation_id=?
            AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 WHERE supersedes=?)
        """, (mid, key, text(prior), prior)).fetchone():
            raise Conflict('原观察不匹配或已更正')
        oid = identifier('OBS')
        db.execute('INSERT INTO mission_observations_v1 VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                   (oid, mid, key, observed, now, result, category, text(body.get('note'), 800),
                    OPERATOR, mission['mode'], prior))
        for eid in identifiers(body.get('evidence_ids', [])):
            if not db.execute("""
                UPDATE mission_evidence_v1 SET observation_id=?
                WHERE evidence_id=? AND mission_id=? AND target_id=? AND observation_id IS NULL
                AND purpose='observation'
            """, (oid, eid, mid, key)).rowcount:
                raise Conflict('照片已登记或不属于此目标', 'EVIDENCE_CONFLICT')
            self.store._read_original(self.store._find(db, eid))
        return {'observation_id': oid}

    def _incident(self, db, mission, body, now):
        fields(body, 'observation_id', 'evidence_id', 'risk_level')
        oid, eid = text(body.get('observation_id')), text(body.get('evidence_id'))
        risk = text(body.get('risk_level', 'unassessed'))
        if risk not in RISKS:
            raise InvalidRequest('风险等级无效')
        row = db.execute("""
            SELECT o.*,p.sha256 FROM mission_observations_v1 o
            JOIN mission_evidence_v1 p USING(mission_id,target_id,observation_id)
            WHERE o.mission_id=? AND o.observation_id=? AND p.evidence_id=? AND o.result='abnormal'
            AND p.purpose='observation'
            AND NOT EXISTS(SELECT 1 FROM mission_observations_v1 WHERE supersedes=o.observation_id)
        """, (mission['mission_id'], oid, eid)).fetchone()
        photo = self.store._find(db, eid)
        if (not row or not photo or photo['event_id'] or photo['sha256'] != row['sha256']
                or (photo['source_type'] == 'mock_robot') != (mission['mode'] == 'exercise')):
            raise Conflict('须选择本次异常观察中尚未上报的原图', 'EVIDENCE_CONFLICT')
        self.store._read_original(photo)
        self.store._annotate(db, eid, dict(description=row['note'], category=row['category'],
                                            risk_level=risk, reported_by=OPERATOR), photo)
        event = 'EVT-API-' + uuid4().hex[:12].upper()
        db.execute('INSERT INTO evidence_events VALUES (?,?,?)', (event, eid, now))
        db.execute('INSERT INTO mission_incidents_v1 VALUES (?,?,?)', (event, eid, oid))
        return dict(event_id=event, observation_id=oid, evidence_id=eid)
