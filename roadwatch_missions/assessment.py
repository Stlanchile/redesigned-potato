"""Read a decision under the caller's journal and evidence transactions."""
import json
import sqlite3

from roadwatch_sensors import accumulated, correlate
from roadwatch_sensors.store import verify
from .linkage import linked, scope
from .store import binding, canonical, digest


def validate(store, db, state, plan):
    event = state['incident_id']
    link = linked(db, event)
    current = scope(store, db, event)
    if (not current or current['mission'] != state['mission_binding']
            or link['scope'] and link['scope'] != canonical(current)):
        raise ValueError('观察已变化')
    row = db.execute('SELECT * FROM sensor_batches_v1 WHERE event_id=? ORDER BY revision DESC LIMIT 1',
                     (event,)).fetchone()
    record = store._record(store._find(db, state['evidence_id']))
    batch = verify(db, row, record)
    pin = batch.pin(record)
    if (pin != state.get('sensor_pin') or batch.digest != link['digest']
            or batch.revision != link['revision'] or pin['time_basis'] == 'report_context'):
        raise ValueError('传感依据已变化')
    records = accumulated(state)
    if not {key for key, record in records.items() if record['source'] != 'photo'}.issubset(
            item.observation_id for item in batch.readings):
        raise ValueError('存在未绑定的传感记录')
    facts = correlate(pin, records.values(), (), batch=batch)
    for item in batch.readings:
        if item.observation_id in records and item.project(pin).record() != records[item.observation_id]:
            raise ValueError('观测与批次不一致')
    active = {f['id'] for f in facts['facts'] if f['metric'] == 'alarm' and f['current']
              and f['asset_id'] == 'P04-CAB' and f['value'] == 'active'}
    if (facts['gaps'] or plan['gaps'] or not active.issubset(plan['evidence_refs'])
            or not any(c['kind'] == 'corroborated' and active.issuperset(c['evidence_refs'])
                       for c in facts['comparisons'])):
        raise ValueError('缺少独立告警印证')
    return sorted(active)


def assessment(store, db, ops, event):
    link = linked(db, event)
    if not link:
        return None
    result = dict(status='blocked', batch_digest=link['digest'], revision=link['revision'])
    if not isinstance(ops, sqlite3.Connection):
        return result
    try:
        session = ops.execute('SELECT * FROM sessions WHERE incident=?', (event,)).fetchone()
        if not session or session['status'] not in ('waiting_human', 'completed'):
            return result
        sid = session['id']
        state = json.loads(session['initial'])
        if state['session_id'] != sid or state['incident_id'] != event:
            return result
        messages = state['messages'] = [json.loads(r[0]) for r in ops.execute(
            'SELECT body FROM messages WHERE sid=? ORDER BY rowid', (sid,))]
        turn = ops.execute("SELECT result FROM turns WHERE sid=? AND node='analysis' ORDER BY rowid DESC",
                           (sid,)).fetchone()
        committed = json.loads(turn[0])['messages']
        msg = committed[-1]
        if msg['kind'] != 'plan' or messages[:len(committed)] != committed:
            return result
        order = json.loads(ops.execute('SELECT body FROM orders WHERE sid=?', (sid,)).fetchone()[0])
        if (order['plan'] != msg['payload'] or order['status'] in ('rejected', 'needs_review')
                or order['order_id'] != 'WO-' + event
                or any(m['kind'] == 'needs_review' for m in messages[len(committed):])):
            return result
        latest = ops.execute("SELECT payload FROM events WHERE sid=? AND type IN "
                             "('workorder.created','workorder.updated') ORDER BY seq DESC LIMIT 1", (sid,)).fetchone()
        if not latest or json.loads(latest[0]) != order:
            return result
        refs = validate(store, db, state, msg['payload'])
        result.update(status='corroborated', session_id=sid, message_id=msg['id'], evidence_refs=refs,
                      decision_digest=digest(canonical([sid, state['sensor_pin'], committed])))
    except (ValueError, TypeError, KeyError, IndexError, OSError, sqlite3.Error):
        return result
    return result


def current_plan(store, locks, state, plan, *, receipts=None):
    mission = state.get('mission_binding') or {}
    if mission.get('target_id') != 'P04-SENSOR' or mission.get('mode') != 'exercise':
        return True
    db = locks.enter_context(store._db(write=True))
    if not linked(db, state['incident_id']):
        return not state.get('sensor_pin')
    try:
        validate(store, db, state, plan)
        if receipts is not None:
            validate_feedback(store, db, state['incident_id'], receipts)
        return True
    except (ValueError, TypeError, KeyError, OSError):
        return False


def validate_feedback(store, db, event, receipts):
    """Recheck every accepted image against both ownership records and earlier bytes."""
    mission = binding(db, event)
    original = store._find(db, mission['evidence_id'])
    seen = {original['sha256']}
    for receipt in receipts:
        if receipt['action'] != 'feedback':
            continue
        for ref in receipt['evidence_refs']:
            row = store._find(db, ref)
            if (not row or row['event_id'] or row['sha256'] in seen or
                    any(row[k] != original[k] for k in
                        ('robot_id', 'mission_id', 'inspection_point_id', 'source_type')) or
                    not db.execute("""SELECT 1 FROM mission_evidence_v1 p JOIN evidence_followups f USING(evidence_id)
                        WHERE p.evidence_id=? AND p.observation_id=? AND p.feedback_for=? AND f.event_id=?
                        AND p.purpose='feedback' AND p.sha256=? AND p.target_id=? AND p.mission_id=?""",
                        (ref, mission['observation_id'], event, event, row['sha256'],
                         mission['target_id'], mission['mission_id'])).fetchone()):
                raise ValueError('复拍证据失效')
            store._read_original(row)
            seen.add(row['sha256'])
