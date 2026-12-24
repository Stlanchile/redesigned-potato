"""Observed alarm episodes and append-only changes. No work-order side effects."""
import json
from uuid import uuid4

from .snapshot import MEASURING, SOURCES, current, utc


def persist(db, scope, assignment, item, action, at, *, action_id=None, note=None):
    item['version'] += 1
    change = dict(action=action, at=at, version=item['version'], action_id=action_id, note=note,
                  operator='部署授权操作席' if action_id else None, state=item['state'],
                  signals=item['signals'], quality=item['quality'],
                  recording=item['recording'], buzzer=item['buzzer'])
    key = item['alert_id']
    db.execute("""INSERT INTO alerts(alert_id,scope,assignment,channel,active,pending,body) VALUES (?,?,?,?,?,?,?)
                  ON CONFLICT(alert_id) DO UPDATE SET active=excluded.active,pending=excluded.pending,body=excluded.body""",
               (key, scope, assignment, item['channel'], item['state'] != 'cleared',
                item['reviewed_at'] is None, json.dumps(item, ensure_ascii=False)))
    db.execute('INSERT INTO changes(alert_id,version,body) VALUES (?,?,?)',
               (key, change['version'], json.dumps(change, ensure_ascii=False)))
    return change


def observe(db, scope, assignment, source, data, link, now):
    """Unknown is not a falling edge. Keep one episode until a definite withdrawal."""
    at = utc(now)
    opened = {r['channel']: json.loads(r['body']) for r in
              db.execute('SELECT channel,body FROM alerts WHERE scope=? AND active=1', (scope,))}
    alarms = data['controls']['alarms']
    for key in SOURCES:
        old = opened.get(key)
        row = current(data['channels'][key], now) if key != 'smoke' else None
        # Gas module status and upstream linkage are independent structured facts.
        # A structured hardware alarm remains observable with a missing
        # concentration. Only a valid normal sample can withdraw that alarm.
        linked = alarms is not None and key in alarms
        module = (row and row['freshness'] == 'fresh' and row['quality'] in
                  ('ok', 'null_value', 'invalid_value', 'unit_mismatch') and
                  row['module_status'] in MEASURING and row['module_status'] != 'normal')
        if not old and not linked and not module:
            continue
        signals = set(old['signals'] if old else ())
        if linked:
            signals.add('linkage')
        elif data['controls']['alarms_complete'] and data['recording'] is True:
            signals.discard('linkage')
        if module:
            signals.add('module')
        elif row and row['available'] and row['module_status'] == 'normal':
            signals.discard('module')
        state = 'reported' if linked or module else 'unknown' if signals else 'cleared'
        quality = 'status_only' if not row else (
            link if link != 'connected' else row['quality'] if row['quality'] != 'ok' else row['freshness'])
        item = old or dict(alert_id='TEL-' + uuid4().hex, version=0, channel=key, source=source,
                           first_seen=at, last_seen=at, read_at=None, reviewed_at=None, association=None,
                           basis=row)
        changes = dict(state=state, quality=quality, signals=sorted(signals),
                       recording=data['recording'], buzzer=data['controls']['buzzer'])
        changed = not old or any(item.get(k) != v for k, v in changes.items())
        item.update(changes)
        if state == 'reported':
            item['last_seen'] = at
        if changed:
            persist(db, scope, assignment, item, 'upstream', at)
        elif state == 'reported':
            db.execute("UPDATE alerts SET body=json_set(body,'$.last_seen',?) WHERE alert_id=?",
                       (at, item['alert_id']))
