"""Mission detail is current. A closure snapshot is created once and read by digest."""
import json

from .assessment import assessment
from .operations import UNAVAILABLE_JOURNAL, incident
from .store import Conflict, MissingResource, canonical, coverage, digest, follow_ups, identifier, rows, text


def photos(db, mid, observation=None):
    items = rows(db, """
        SELECT p.*,e.source_capture_time,e.received_at,e.capture_requested_at,e.file_size,e.source_type,
               e.robot_id, ev.id AS event_id, ev.reported_at, ef.event_id AS attached_to
        FROM mission_evidence_v1 p JOIN evidence e USING(evidence_id)
        LEFT JOIN evidence_events ev USING(evidence_id) LEFT JOIN evidence_followups ef USING(evidence_id)
        WHERE p.mission_id=? AND (? IS NULL OR p.observation_id=?) ORDER BY p.rowid
    """, (mid, observation, observation))
    for photo in items:
        photo['image_url'] = '/api/evidence/' + photo['evidence_id'] + '/image'
    return items


def detail(db, ops, mission, store, settings):
    mid = mission['mission_id']
    targets = rows(db, """
        SELECT target_id,name,sequence,requirement FROM mission_targets_v1 WHERE mission_id=?
        ORDER BY sequence IS NULL,sequence,target_id
    """, (mid,))
    observations = rows(db, """
        SELECT o.*,c.observation_id AS superseded_by FROM mission_observations_v1 o
        LEFT JOIN mission_observations_v1 c ON c.supersedes=o.observation_id
        WHERE o.mission_id=? ORDER BY o.rowid
    """, (mid,))
    seen = {o['target_id'] for o in observations}
    for item in targets:
        item.update(planned=item['sequence'] is not None, covered=item['target_id'] in seen)
    evidence = photos(db, mid)
    incidents = []
    for photo in evidence:
        if photo['event_id']:
            refs = {k: photo[k] for k in ('event_id', 'evidence_id', 'observation_id', 'target_id', 'reported_at')}
            if photo['target_id'] == 'P04-SENSOR':
                decision = assessment(store, db, ops, photo['event_id'])
                if decision:
                    refs['assessment'] = decision
            incidents.append(dict(refs, **incident(ops, photo['event_id'], evidence=store, settings=settings)))
    choices = [json.loads(r[0]) for r in db.execute(
        'SELECT choice FROM mission_choices_v1 WHERE mission_id=? ORDER BY revision', (mid,))]
    return dict(mission, lesson_choices=choices, coverage=coverage(db, mid), targets=targets, observations=observations,
                evidence=evidence, incidents=incidents, follow_ups=follow_ups(db, mid),
                hazard_verification='unverified')


def close(db, ops, mission, store, settings, reason, *, missing_checks=None):
    mid = mission['mission_id']
    if ops is UNAVAILABLE_JOURNAL:
        raise Conflict('运行日志暂不可用，请恢复后重试结束任务', 'STORAGE_UNAVAILABLE')
    snapshot = detail(db, ops, mission, store, settings)
    if ops is not None and any(i['session_status'] == 'unavailable' for i in snapshot['incidents']):
        raise Conflict('事件运行记录不完整，请恢复后重试结束任务', 'STORAGE_UNAVAILABLE')
    gaps = [t['target_id'] for t in snapshot['targets'] if t['planned'] and not t['covered']]
    if gaps and not reason:
        raise Conflict('存在未巡检目标，请填写结束原因')
    now = mission['ended_at']
    snapshot.update(missed_targets=gaps, reason=text(reason, 800) if reason else '', generated_at=now)

    def require(key, kind, oid=None, event=None, order=None):
        db.execute("""
            INSERT INTO mission_followups_v1
                (follow_up_id,mission_id,target_id,reason,created_at,observation_id,event_id,order_id)
            VALUES (?,?,?,?,?,?,?,?)
        """, (identifier('FU'), mid, key, kind, now, oid, event, order))

    if missing_checks:
        missing_checks(db, mission)
    else:
        for key in gaps:
            require(key, 'missed')
    events = {i['observation_id']: i['event_id'] for i in snapshot['incidents']}
    for item in snapshot['observations']:
        if not item['superseded_by'] and item['result'] == 'abnormal':
            oid = item['observation_id']
            require(item['target_id'], 'abnormal', oid, events.get(oid))
    for item in snapshot['incidents']:
        order = item['order']
        if order and not order['accepted']:
            require(item['target_id'], 'maintenance', item['observation_id'], item['event_id'], order['order_id'])
    snapshot['follow_ups'] = follow_ups(db, mid, outstanding=True)
    raw = canonical(snapshot)
    db.execute('INSERT INTO mission_reports_v1 VALUES (?,?,?,?)', (mid, now, raw, digest(raw)))
    return {'report_sha256': digest(raw)}


def report(db, mid):
    row = db.execute('SELECT * FROM mission_reports_v1 WHERE mission_id=?', (mid,)).fetchone()
    if not row:
        raise MissingResource('尚无任务报告')
    if digest(row['snapshot']) != row['sha256']:
        raise Conflict('任务报告校验失败', 'STORAGE_UNAVAILABLE')
    return dict(snapshot=json.loads(row['snapshot']), sha256=row['sha256'])
