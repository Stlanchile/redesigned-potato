"""As-of operational memory. No observation notes, identifiers or photos in tool output."""
from datetime import datetime, timedelta, timezone

from .operations import incident, journal, stream_key
from .reports import photos
from .store import VERSION, InvalidRequest, binding, fields, rows, target, text

# Apply the same cutoff to corrections. A later correction cannot erase what
# was known at the time of an earlier inspection.
PRIOR = """
    FROM mission_observations_v1 o JOIN missions_v1 m USING(mission_id)
    WHERE o.target_id=:target_id AND o.provenance=:mode AND m.mode=:mode
      AND m.catalog_version=:catalog_version AND o.mission_id<>:mission_id
      AND o.observed_at BETWEEN :start AND :cutoff AND o.recorded_at<=:cutoff
      AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 c
                      WHERE c.supersedes=o.observation_id AND c.recorded_at<=:cutoff)
"""


def window(scope):
    dt = datetime.fromisoformat(scope['observed_at'])
    lower = max(dt, datetime.min.replace(tzinfo=timezone.utc) + timedelta(days=30))
    start = (lower - timedelta(days=30)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    return dict(scope, start=start, cutoff=scope['observed_at'])


def recurrence(db, scope):
    if not scope.get('category') or scope['category'] == 'other':
        return None
    sql = PRIOR + " AND o.result='abnormal' AND o.category=:category"
    count, missions = db.execute('SELECT count(*),count(DISTINCT o.mission_id)' + sql, scope).fetchone()
    dates = {r[0] for r in db.execute('SELECT DISTINCT substr(o.observed_at,1,10)' + sql, scope)}
    dates.add(scope['cutoff'][:10])
    return dict(recurring=missions >= 1, category=scope['category'], occurrences=count+1,
                distinct_missions=missions+1, dates=sorted(dates), days=30)


def agent_history(service, state):
    with journal(service.path) as ops, service.evidence._db() as db:
        db.execute('BEGIN')
        record = binding(db, state['incident_id'])
        if (not record or record != state.get('mission_binding') or record['catalog_version'] != VERSION
                or record['evidence_id'] != state['evidence_id'] or record['target_id'] != state['location']
                or (record['mode'] == 'exercise') != state['fixture']):
            raise InvalidRequest('任务关联不符')
        photo = service.evidence._find(db, record['evidence_id'])
        if (not photo or photo['robot_id'] != state['robot_id'] or photo['event_id'] != state['incident_id']
                or photo['mission_id'] != record['mission_id'] or photo['inspection_point_id'] != state['location']
                or (photo['source_type'] == 'mock_robot') != state['fixture']):
            raise InvalidRequest('任务证据不符')
        scope = window(record)
        observations = rows(db, """
            SELECT substr(o.observed_at,1,10) AS date,o.result,o.category
        """ + PRIOR + ' ORDER BY o.observed_at DESC,o.rowid DESC LIMIT 13', scope)
        events = rows(db, """
            SELECT i.event_id FROM mission_incidents_v1 i JOIN evidence_events e ON i.event_id=e.id
            WHERE e.reported_at<=:cutoff AND i.observation_id IN (SELECT o.observation_id
        """ + PRIOR + ') ORDER BY e.reported_at DESC LIMIT 31', scope)
        pending = False
        unknown = len(events) > 30
        for event in events[:30]:
            item = incident(ops, event['event_id'], cutoff=scope['cutoff'])
            unknown |= item['session_status'] == 'unavailable'
            if item['order'] and not item['order']['accepted']:
                pending = True
        outstanding = db.execute("""
            SELECT 1 FROM mission_followups_v1 f JOIN missions_v1 m USING(mission_id)
            WHERE f.target_id=:target_id AND m.mode=:mode AND m.catalog_version=:catalog_version
            AND f.mission_id<>:mission_id AND f.created_at<=:cutoff
            AND (f.reviewed_at IS NULL OR f.reviewed_at>:cutoff) LIMIT 1
        """, scope).fetchone()
        return dict(historical=True, observations=observations[:12], truncated=len(observations)>12,
                    recurrence=recurrence(db, scope), outstanding_work=True if pending else None if unknown else False,
                    outstanding_follow_up=bool(outstanding), hazard_verification='unverified')


def verify_original(store, row):
    try:
        record = store.get(row['evidence_id'])
        if not record or record['sha256'] != row['sha256']:
            return 'integrity_failed'
        store._read_original(record)
        return 'verified'
    except OSError as exc:
        return 'unavailable' if isinstance(exc.__cause__, FileNotFoundError) else 'integrity_failed'


def compare(store, settings, ops, left, right):
    for photo in (left, right):
        photo['integrity'] = verify_original(store, photo)
        if photo['integrity'] != 'verified':
            photo.pop('image_url', None)
        if photo['event_id']:
            photo['operations'] = incident(ops, photo['event_id'], evidence=store, settings=settings, measurements=True)
    def measured(photo):
        sensor = photo.get('operations', {}).get('sensor') or {}
        return {stream_key(r): r for r in sensor.get('readings', ())}
    current, previous = measured(left), measured(right)
    verified = all(p['integrity'] == 'verified' for p in (left, right))
    return dict(current=left, previous=right, identical=(left['sha256'] == right['sha256']) if verified else None,
                measurements=[dict(current=r, previous=previous[k]) for k, r in current.items() if k in previous])


def history(db, ops, store, settings, mission, params, now):
    fields(params, 'target_id', 'observation_id', 'current_evidence_id', 'previous_evidence_id', 'offset')
    key = target(mission, params.get('target_id'))['target_id']
    mid = mission['mission_id']
    oid = params.get('observation_id')
    current = db.execute("""
        SELECT o.* FROM mission_observations_v1 o WHERE mission_id=? AND target_id=?
        AND (? IS NULL OR observation_id=?) AND NOT EXISTS (
            SELECT 1 FROM mission_observations_v1 c WHERE c.supersedes=o.observation_id)
        ORDER BY observed_at DESC,rowid DESC LIMIT 1
    """, (mid, key, oid, oid)).fetchone()
    if oid is not None and not current:
        raise InvalidRequest('观察不属于此目标或已更正')
    scope = window(dict(mission, target_id=key, observed_at=current['observed_at'] if current else now,
                        category=current['category'] if current else None))
    try:
        offset = int(params.get('offset', 0))
        if not 0 <= offset < 2**31:
            raise ValueError
    except ValueError:
        raise InvalidRequest('分页参数无效', 'INVALID_CURSOR') from None
    # Operators can browse older observations. Recurrence retains the fixed 30-day window.
    items = rows(db, 'SELECT o.*,m.title' + PRIOR + ' ORDER BY o.observed_at DESC,o.rowid DESC LIMIT 51 OFFSET :offset',
                 dict(scope, start='', offset=offset))
    previous = []
    for item in items[:50]:
        item['evidence'] = [p for p in photos(db, item['mission_id'], item['observation_id'])
                            if p['purpose'] == 'observation']
        previous.extend(item['evidence'])
    result = dict(target_id=key, observation_id=current['observation_id'] if current else None,
                  reference_time=scope['cutoff'], observations=items[:50], has_more=len(items)>50,
                  recurrence=recurrence(db, scope), historical=True)
    if 'current_evidence_id' in params or 'previous_evidence_id' in params:
        first, second = text(params.get('current_evidence_id')), text(params.get('previous_evidence_id'))
        left = next((p for p in photos(db, mid) if p['evidence_id'] == first and p['observation_id']
                     and p['purpose'] == 'observation' and p['target_id'] == key), None)
        right = next((p for p in previous if p['evidence_id'] == second), None)
        if not left or not right or not current or current['observation_id'] != left['observation_id']:
            raise InvalidRequest('请选择同一巡检目标的本次原图和历史原图')
        result['comparison'] = compare(store, settings, ops, left, right)
    return result
