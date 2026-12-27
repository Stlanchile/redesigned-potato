"""Shared writes use the evidence transaction, including the original image and audit receipt."""
import hashlib
import json
from datetime import datetime, timezone
from uuid import uuid4

from roadwatch_spatial.exercise import VERSION as EXERCISE, targets as exercise_targets
from roadwatch_spatial.catalog import ASSETS, CATALOG, POINTS, semantic

OPERATOR = '部署授权操作席'
VERSION = CATALOG['version']
MODES = ('exercise', 'field')


class InvalidRequest(ValueError):
    def __init__(self, message, reason='INVALID_REQUEST'):
        self.reason = reason
        super().__init__(message)


class Conflict(InvalidRequest):
    def __init__(self, message, reason='STATE_CONFLICT'):
        super().__init__(message, reason)


class MissingResource(KeyError):
    pass


def identifier(prefix):
    return prefix + '-' + uuid4().hex


def canonical(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':'))


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def timestamp(value):
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is not None:
            return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    except (TypeError, ValueError, OverflowError):
        pass
    raise InvalidRequest('请填写含时区的观察时间')


def text(value, limit=100):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise InvalidRequest(f'必填文本须为 1 至 {limit} 个字符')
    return value.strip()


def fields(data, *allowed):
    if not isinstance(data, dict) or data.keys() - set(allowed):
        raise InvalidRequest('请求字段无效')


def identifiers(values):
    if (not isinstance(values, list) or len(values) > 100 or
            any(not isinstance(v, str) for v in values) or len(set(values)) != len(values)):
        raise InvalidRequest('关联编号列表无效或重复')
    return values


def catalog(mode):
    if mode not in MODES:
        raise InvalidRequest('请选择演练或现场巡检')
    return {key: dict(target_id=key, name=item['name'], kind='point' if key in POINTS else 'asset',
                      provenance=item.get('provenance', 'existing'), point_id=scope['point_id'])
            for key, item in (POINTS | ASSETS).items() if (scope := semantic(key, mode == 'exercise'))}


def target(mission, key):
    if mission['catalog_version'] == EXERCISE and mission['mode'] == 'exercise':
        item = {v['target_id']: v for v in exercise_targets()}.get(text(key))
        if not item:
            raise InvalidRequest('目标不属于此演练模板')
        return item
    if mission['catalog_version'] != VERSION:
        raise Conflict('巡检目录版本已变化', 'REVISION_CONFLICT')
    item = catalog(mission['mode']).get(text(key))
    if not item:
        raise InvalidRequest('目标不在此类巡检的目录中')
    return item


def rows(db, sql, args=()):
    return [dict(r) for r in db.execute(sql, args)] if db is not None else []


def get(db, mid):
    row = db.execute('SELECT * FROM missions_v1 WHERE mission_id=?', (mid,)).fetchone() if db else None
    if not row:
        raise MissingResource('巡检任务不存在')
    return dict(row)


def coverage(db, mid):
    planned, covered = db.execute("""
        SELECT count(*), coalesce(sum(EXISTS (
            SELECT 1 FROM mission_observations_v1 o
            WHERE o.mission_id=t.mission_id AND o.target_id=t.target_id
        )),0) FROM mission_targets_v1 t WHERE mission_id=? AND sequence IS NOT NULL
    """, (mid,)).fetchone()
    return dict(covered=covered, planned=planned, missed=planned-covered)


def binding(db, event):
    row = db.execute("""
        SELECT m.mission_id,m.mode,m.catalog_version,o.target_id,o.observation_id,
               o.observed_at,o.category,i.evidence_id
        FROM mission_incidents_v1 i JOIN mission_observations_v1 o USING(observation_id)
        JOIN missions_v1 m USING(mission_id)
        JOIN evidence_events ev ON ev.id=i.event_id AND ev.evidence_id=i.evidence_id
        JOIN evidence e ON e.evidence_id=i.evidence_id
        JOIN mission_evidence_v1 p ON p.evidence_id=i.evidence_id AND p.sha256=e.sha256
          AND p.purpose='observation' AND p.observation_id=o.observation_id
        WHERE i.event_id=?
    """, (event,)).fetchone()
    return dict(row) if row else None


def follow_ups(db, mid=None, *, outstanding=False):
    result = rows(db, """
        SELECT f.*,m.mode,m.catalog_version FROM mission_followups_v1 f JOIN missions_v1 m USING(mission_id)
        WHERE (? IS NULL OR f.mission_id=? OR EXISTS (
            SELECT 1 FROM mission_links_v1 l WHERE l.mission_id=? AND l.follow_up_id=f.follow_up_id))
        AND (?=0 OR f.reviewed_at IS NULL) ORDER BY created_at,f.rowid
    """, (mid, mid, mid, outstanding))
    for item in result:
        item['links'] = rows(db, 'SELECT mission_id,linked_at FROM mission_links_v1 WHERE follow_up_id=?',
                             (item['follow_up_id'],))
    return result


def link(db, mission, fid, now, *, outcome=None, observation=None):
    mid = mission['mission_id']
    requirement = db.execute("""
        SELECT f.*,m.mode,m.catalog_version,m.ended_at FROM mission_followups_v1 f
        JOIN missions_v1 m USING(mission_id) WHERE follow_up_id=?
    """, (text(fid),)).fetchone()
    if not requirement or requirement['reviewed_at']:
        raise Conflict('复检要求不存在或已复核')
    key = requirement['target_id']
    if (mid == requirement['mission_id'] or mission['created_at'] < requirement['ended_at']
            or any(mission[k] != requirement[k] for k in ('mode', 'catalog_version'))):
        raise InvalidRequest('复检必须使用同一来源、目录和目标的后续任务')
    if outcome is None:
        if mission['status'] != 'planned' or not db.execute("""
            SELECT 1 FROM mission_targets_v1 WHERE mission_id=? AND target_id=? AND sequence IS NOT NULL
        """, (mid, key)).fetchone():
            raise Conflict('请在新计划中选入原目标')
    else:
        obs = db.execute("""
            SELECT * FROM mission_observations_v1 o WHERE mission_id=? AND target_id=? AND observation_id=?
              AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 c WHERE c.supersedes=o.observation_id)
        """, (mid, key, text(observation))).fetchone()
        if not obs or obs['observed_at'] <= requirement['created_at']:
            raise InvalidRequest('请关联复检要求产生后同一目标的有效观察')
        db.execute("""
            UPDATE mission_followups_v1 SET outcome=?,reviewed_at=?,reviewer=?,reviewed_observation_id=?
            WHERE follow_up_id=?
        """, (text(outcome, 800), now, OPERATOR, observation, fid))
    db.execute('INSERT INTO mission_links_v1 VALUES (?,?,?,?) ON CONFLICT DO NOTHING', (fid, mid, key, now))
