"""Operator-only precedent projection. Never part of the model history tool."""
import json
import sqlite3
from roadwatch_rag import RagError
from .assessment import validate_feedback
from .operations import incident, UNAVAILABLE_JOURNAL
from .store import binding, InvalidRequest, canonical, Conflict, fields, rows


def precedents(db, ops, store, knowledge, mission, observation):
    if not observation or not knowledge or not ops or ops is UNAVAILABLE_JOURNAL or mission['mode'] != 'exercise':
        return []
    current = db.execute("""SELECT * FROM mission_observations_v1 o WHERE mission_id=?
        AND observation_id=? AND result='abnormal' AND category<>'other'
        AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 WHERE supersedes=o.observation_id)""",
        (mission['mission_id'], observation)).fetchone()
    if not current:
        return []
    sources = rows(db, """SELECT i.event_id FROM mission_incidents_v1 i
        JOIN mission_observations_v1 o USING(observation_id) JOIN missions_v1 m USING(mission_id)
        WHERE m.mode=? AND m.catalog_version=? AND m.mission_id<>? AND m.status='closed'
        AND o.target_id=? AND o.category=? AND o.observed_at<=? AND o.result='abnormal'
        AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 WHERE supersedes=o.observation_id)
        ORDER BY o.observed_at DESC LIMIT 50""", (mission['mode'], mission['catalog_version'],
        mission['mission_id'], current['target_id'], current['category'], current['observed_at']))
    result = []
    for source in sources:
        event = source['event_id']
        origin = binding(db, event)
        prior = incident(ops, event)
        if not (origin and prior['report'] and prior['order'] and prior['order']['accepted']):
            continue
        sid = prior['session_id']
        turn = ops.execute("SELECT result FROM turns WHERE sid=? AND node='submit_lesson'", (sid,)).fetchone()
        if not turn:
            continue
        lesson_id = json.loads(turn[0])['lesson_id']
        order = json.loads(ops.execute('SELECT body FROM orders WHERE sid=?', (sid,)).fetchone()[0])
        refs = [ref for r in order['receipts'] if r['action'] == 'feedback' for ref in r['evidence_refs']]
        if not refs or not set(refs).issubset(store.related_ids(event)):
            continue
        try:
            store._read_original(store._find(db, origin['evidence_id']))
            validate_feedback(store, db, event, order['receipts'])
            lesson = knowledge().precedent(lesson_id, event, order['order_id'])
        except (RagError, ValueError, OSError, sqlite3.Error):
            continue
        if lesson:
            result.append(dict(lesson, event_id=event, mission_id=origin['mission_id'],
                               order_id=order['order_id'], feedback=refs,
                               returns=[r['note'] for r in order['receipts'] if r['action']=='return_for_followup']))
    return result


def choose(db, ops, store, knowledge, mission, body, now):
    fields(body, 'action', 'observation_id', 'document_id', 'version', 'adopt')
    if type(body.get('adopt')) is not bool or type(body.get('version')) is not int:
        raise InvalidRequest('请选择经验版本和采纳决定')
    oid = body.get('observation_id')
    if not isinstance(oid, str) or not isinstance(body.get('document_id'), str):
        raise InvalidRequest('请选择观察与经验')
    for lesson in precedents(db, ops, store, knowledge, mission, oid):
        if lesson['document_id'] == body['document_id'] and lesson['version'] == body['version']:
            db.execute('INSERT INTO mission_choices_v1 VALUES (?,?,?)',
                       (mission['mission_id'], mission['revision'],
                        canonical(dict(lesson, observation_id=oid, adopt=body['adopt'], at=now))))
            return {}
    raise Conflict('经验不再适用，请刷新历史')
