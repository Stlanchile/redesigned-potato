"""One passive view of the existing operations journal. Never schedules graph work."""
import json
from contextlib import contextmanager
from hashlib import sha256
from time import monotonic

from incident_agents.handle import TRANSITIONS

from .common import EVENT, Problem, consistent, missing, valid

# Project scalars only for a list. Do not read messages, checkpoints, full plans or images.
SUMMARY = """
SELECT s.id,s.incident,s.status,s.pending,
       json_extract(s.initial,'$.incident_id') AS initial_incident,
       json_extract(s.initial,'$.session_id') AS initial_sid,
       json_extract(s.initial,'$.mission_binding') AS binding,
       json_extract(s.initial,'$.location') AS point,
       json_extract(s.initial,'$.evidence_id') AS photo,
       json_extract(s.initial,'$.fixture') AS fixture,
       json_extract(c.payload,'$.evidence_id') AS initial_photo,
       json_extract(c.payload,'$.inspection_point_id') AS initial_point,
       json_extract(c.payload,'$.source_type') AS source_type,
       o.version,json_extract(o.body,'$.order_id') AS oid,json_extract(o.body,'$.status') AS state,
       json_extract(o.body,'$.plan.steps[0].owner_role') AS role,
       json_extract(o.body,'$.plan.steps[0].action') AS title,
       json_array_length(o.body,'$.receipts') AS receipts,
       json_extract(o.body,'$.receipts[#-1].action') AS last_action,
       json_extract(o.body,'$.receipts[#-2].action') AS previous_action,
       json_array_length(o.body,'$.receipts[#-2].evidence_refs') AS feedback,
       (SELECT count(*) FROM events v WHERE v.sid=s.id
         AND v.type IN ('workorder.created','workorder.updated')) AS version_count,
       (SELECT count(*) FROM actions a WHERE a.sid=s.id) =
       (SELECT count(*) FROM events e WHERE e.sid=s.id AND e.type='approval.received')
       AND NOT EXISTS (
         SELECT 1 FROM events e LEFT JOIN actions a
           ON a.sid=e.sid AND a.id=json_extract(e.payload,'$.client_action_id')
         WHERE e.sid=s.id AND e.type='approval.received'
           AND (a.id IS NULL OR a.command IS NOT e.payload
             OR a.id IS NOT json_extract(a.body,'$.action_id')
             OR a.interrupt IS NOT json_extract(a.body,'$.interrupt_id')
             OR coalesce(json_extract(a.body,'$.session_id'),a.sid) IS NOT a.sid
             OR json_extract(a.body,'$.action') IS NOT json_extract(e.payload,'$.action')
             OR json_extract(a.body,'$.action') IS NOT json_extract(e.payload,'$.update.action')
             OR json_extract(a.body,'$.note') IS NOT json_extract(e.payload,'$.update.note')
             OR json_extract(a.body,'$.work_order_id') IS NOT json_extract(e.payload,'$.update.order_id')
             OR coalesce(json_extract(a.body,'$.evidence_refs'),'[]') IS NOT
                json_extract(e.payload,'$.update.evidence_refs'))
       ) AS registered,
       NOT EXISTS (
         SELECT 1 FROM events v WHERE v.sid=s.id AND v.type='workorder.updated'
           AND json_extract(v.payload,'$.receipts[#-1]') IS NOT (
             SELECT json_extract(p.payload,'$.update') FROM events p
              WHERE p.sid=v.sid AND p.type='approval.received' AND p.seq<v.seq ORDER BY p.seq DESC LIMIT 1)
       ) AS receipts_matched,
       first.at AS created_at,last.at AS updated_at,last.seq AS committed,
       (last.payload=o.body OR json(last.payload)=json(o.body)) AS agrees,
       (SELECT payload FROM events WHERE sid=s.id AND type='approval.required'
          ORDER BY seq DESC LIMIT 1) AS required,
       (SELECT seq FROM events WHERE sid=s.id ORDER BY seq DESC LIMIT 1) AS cursor
       {extra}
FROM sessions s
LEFT JOIN orders o ON o.sid=s.id
LEFT JOIN events c ON c.sid=s.id AND c.seq=1 AND c.type='session.created'
LEFT JOIN events first ON first.sid=s.id AND first.seq=(
    SELECT min(seq) FROM events WHERE sid=s.id AND type='workorder.created')
LEFT JOIN events last ON last.sid=s.id AND last.seq=(
    SELECT max(seq) FROM events WHERE sid=s.id AND type IN ('workorder.created','workorder.updated'))
"""

FACTS = """
SELECT sid,seq,rowid AS position,at,type,
       json_extract(payload,'$.order_id') AS oid,
       json_extract(payload,'$.status') AS status,
       json_array_length(payload,'$.receipts')+1 AS version,
       json_extract(payload,'$.receipts[#-1].action') AS action,
       json_extract(payload,'$.interrupt_id') AS interrupt_id,
       json_extract(payload,'$.actions') AS actions
FROM events WHERE type IN ('workorder.created','workorder.updated','approval.required')
  AND (type!='approval.required' OR json_extract(payload,'$.work_order_id') IS NULL)
"""

STATES = {'draft', *TRANSITIONS.values()}
FLOW = {'draft': '待审批', 'approved': '待签收', 'acknowledged': '待反馈',
        'awaiting_acceptance': '待验收', 'resolved': '已验收', 'rejected': '已拒绝', 'needs_review': '转复核'}


def interrupt_key(value):
    return 'I' + sha256(value.encode()).hexdigest()[:32]


def verify(row, record):
    sid, event = row['id'], row['incident']
    consistent(valid(sid, 'SWARM-[0-9a-f]{32}') and valid(event, EVENT) and record
               and row['initial_incident'] == event and row['initial_sid'] == sid
               and row['point'] == record['target_id'] == row['initial_point']
               and row['photo'] == record['evidence_id'] == row['initial_photo']
               and row['fixture'] == record['fixture'] == (row['source_type'] == 'mock_robot')
               and json.loads(row['binding'] or 'null') == record['mission_binding'])
    version = row['version']
    consistent(row['registered'] and row['receipts_matched'] and row['version_count'] == (version or 0))
    if version is None:
        consistent(row['committed'] is None and not row['oid'] and not row['created_at'])
    else:
        consistent(row['agrees'] and row['created_at'] and row['state'] in STATES
                   and row['oid'] == 'WO-' + event and type(version) is int
                   and type(row['receipts']) is int and version == row['receipts'] + 1
                   and ((version == 1) == (row['state'] == 'draft')))
        if row['state'] == 'resolved':
            consistent(row['last_action'] == 'accept' and row['previous_action'] == 'feedback' and row['feedback'])
    pending = json.loads(row['pending'] or 'null')
    consistent(row['status'] in ('queued', 'running', 'waiting_human', 'waiting_evidence', 'needs_review',
                                 'failed', 'completed', 'cancelled'))
    consistent((pending is not None) == (row['status'] in ('waiting_human', 'waiting_evidence', 'needs_review')))
    if pending is not None:
        consistent(isinstance(pending, dict) and pending == json.loads(row['required'] or 'null')
                   and isinstance(pending.get('interrupt_id'), str) and pending['interrupt_id'])
        actions = pending.get('actions')
        consistent(isinstance(actions, list) and actions and all(isinstance(a, str) for a in actions)
                   and len(actions) == len(set(actions)))
        if row['status'] == 'waiting_human':
            consistent(version and type(pending.get('expected_version')) is int and pending['expected_version'] == version
                       and pending.get('work_order_id') == row['oid']
                       and all((row['state'], action) in TRANSITIONS for action in actions))
        else:
            allowed = {'supply_photo', 'request_review'} if row['status'] == 'waiting_evidence' else {'record_review', 'reassess'}
            consistent(not pending.keys() & {'work_order_id', 'expected_version'} and set(actions) <= allowed)
    return pending


def order(row, record, pending, disabled):
    actions = pending['actions'] if row['status'] == 'waiting_human' and not disabled else []
    return dict(source='swarm', order_id=row['oid'], session_id=row['id'], incident_id=row['incident'],
                mission_id=record['mission_id'], target_id=record['target_id'], fixture=record['fixture'],
                title=row['title'] or '事件处置', owner_role=row['role'], priority=None, due_at=None,
                status=row['state'], session_status=row['status'], version=row['version'],
                accepted=row['state'] == 'resolved', created_at=row['created_at'], updated_at=row['updated_at'],
                allowed_actions=actions, pending=bool(actions), unavailable_reason=disabled,
                required_inputs={a: ['note', 'evidence_refs'] if a == 'feedback' else ['note'] for a in actions})


def notice(row, record, pending, disabled, fact):
    version = fact['version']
    if version is not None:
        consistent(fact['oid'] == row['oid'] and 1 <= version <= row['version'])
        key = 'V' + str(version)
        kind, title = 'work_order', '工单' + FLOW[fact['status']]
        current = row['committed'] == fact['seq'] and row['status'] == 'waiting_human'
    else:
        key = interrupt_key(fact['interrupt_id'])
        photo = 'supply_photo' in json.loads(fact['actions'])
        kind, title = ('evidence', '待补证') if photo else ('review', '待复核')
        current = bool(pending and pending['interrupt_id'] == fact['interrupt_id'])
    return dict(notification_id=f"N-S-{row['id'][6:]}-{key}", source='swarm', type=kind,
                title=title, owner_role=row['role'], created_at=fact['at'], order_id=row['oid'],
                mission_id=record['mission_id'], session_id=row['id'], incident_id=row['incident'],
                version=version, status=fact['status'], action=fact['action'], pending=current and not disabled,
                current_status=row['state'] if version else row['status'],
                reason=(disabled if current else 'ended' if row['status'] in ('completed','cancelled') else 'superseded'),
                _position=fact['position'])


def history(db, sid, body):
    """Keep registration and commit distinct, even if a worker failed or entered review."""
    items, receipts, registered, state = [], [], [], None
    for row in db.execute("""
        SELECT e.seq,e.type,e.at,e.payload,a.command,a.body FROM events e
        LEFT JOIN actions a ON e.type='approval.received' AND a.sid=e.sid
          AND a.id=json_extract(e.payload,'$.client_action_id')
        WHERE e.sid=? AND e.type IN ('workorder.created','workorder.updated','approval.received')
        ORDER BY e.seq""", (sid,)):
        data = json.loads(row['payload'])
        item = dict(sequence=str(row['seq']), at=row['at'], type=row['type'])
        if row['type'] == 'approval.received':
            update = data['update']
            if not update['order_id']:
                continue
            request = json.loads(row['body'] or 'null')
            consistent(request and data == json.loads(row['command']) and update['order_id'] == body['order_id']
                       and request['work_order_id'] == body['order_id'] and request['action_id'] == data['client_action_id']
                       and data['action'] == update['action'] == request['action'])
            registered.append(update)
            item.update(version=None, action=data['action'], action_id=data['client_action_id'])
        else:
            consistent(data['order_id'] == body['order_id'] and data['plan'] == body['plan'])
            if row['type'] == 'workorder.updated':
                last = data['receipts'][-1]
                consistent(registered and registered[-1] == last
                           and TRANSITIONS.get((state, last['action'])) == data['status'])
                receipts.append(last)
                item.update(action=last['action'], receipt=last)
            state = data['status']
            consistent(data['receipts'] == receipts)
            item.update(version=len(receipts)+1, status=state)
        items.append(item)
    consistent(receipts == body['receipts'])
    return items


class Swarm:
    def __init__(self, source, reader, overview, relations):
        self.source, self.reader, self.overview, self.relations = source, reader, overview, relations

    @contextmanager
    def snapshot(self):
        path, disabled = self.source()
        try:
            path.stat()
        except FileNotFoundError:
            if not disabled:
                raise Problem(503, '运行日志缺失', 'STORAGE_UNAVAILABLE')
            yield None, disabled, 0
            return
        with self.reader(path, monotonic() + 3) as db:
            # Pin the journal first. The append-only event waterline is never a sort key.
            water = db.execute('SELECT coalesce(max(rowid),0) FROM events').fetchone()[0]
            yield db, disabled, water

    def rows(self, db, *, event=None, sid=None, detail=False):
        if db is None:
            return {}
        where, args = (' WHERE s.incident=?', (event,)) if event else ((' WHERE s.id=?', (sid,)) if sid else ('', ()))
        rows = db.execute(SUMMARY.format(extra=',o.body' if detail else '') + where, args).fetchall()
        if not (sid or event) or not rows:
            # A missing parent must not turn a committed order into an empty
            # list, or an invitation to create a replacement for the same event.
            orphan = db.execute("""
                SELECT 1 FROM orders o LEFT JOIN sessions s ON s.id=o.sid
                WHERE s.id IS NULL AND (? IS NULL OR o.sid=?)
                  AND (? IS NULL OR json_extract(o.body,'$.order_id')=?) LIMIT 1
            """, (sid, sid, event, 'WO-' + event if event else None)).fetchone()
            consistent(orphan is None)
        records = self.relations.events(r['incident'] for r in rows) if rows else {}
        result = {}
        for row in rows:
            record = records.get(row['incident'])
            result[row['id']] = (row, record, verify(row, record))
        return result

    def detail(self, oid, *, timeline=False):
        with self.snapshot() as (db, disabled, _):
            found = self.rows(db, event=oid[3:], detail=True)
            if not found:
                missing()
            row, record, pending = next(iter(found.values()))
            if row['oid'] != oid:
                missing()
            body = json.loads(row['body'])
            items = history(db, row['id'], body)
            if timeline:
                return items
            view = self.overview(db, row['id'], monotonic() + 1)
            result = order(row, record, pending, disabled)
            consistent(view['work_order']['order_id'] == oid and view['mission_binding'] == record['mission_binding'])
            if result['pending']:
                consistent(view['next_step']['owner'] == 'operator'
                           and result['required_inputs'] == view['next_step']['required_inputs'])
            result.update(receipts=body['receipts'], plan=body['plan'], mission_binding=record['mission_binding'],
                          original_evidence_id=record['evidence_id'],
                          assessment=view['assessment'], evidence=view['evidence'], pending_action=view['pending_action'],
                          next_step=view['next_step'], last_sequence=str(row['cursor']), report_id=view['report_id'],
                          lesson_id=view['lesson_id'], committed_sequence=str(row['committed']),
                          registration=next((i for i in reversed(items) if i['type'] == 'approval.received'), None))
            return result

    def read(self, *, inbox=False, event=None, sid=None):
        with self.snapshot() as (db, disabled, water):
            rows = self.rows(db, event=event, sid=sid)
            status = disabled or 'available'
            if db is None:
                status = 'absent'
            if inbox:
                result = {}
                if db is not None:
                    sql, args = (FACTS + ' AND sid=?', (sid,)) if sid else (FACTS, ())
                    for fact in db.execute(sql, args):
                        consistent(fact['sid'] in rows)
                        item = notice(*rows[fact['sid']], disabled, fact)
                        key = item['notification_id']
                        if key in result:
                            consistent(item['type'] != 'work_order')
                            continue
                        result[key] = item
                return list(result.values()), status, water, None
            locator = None
            if event:
                if rows:
                    row, record, pending = next(iter(rows.values()))
                    state = 'ordered' if row['oid'] else row['status']
                    if not row['oid'] and row['status'] in ('needs_review', 'completed'):
                        view = self.overview(db, row['id'], monotonic() + 1)
                        if (view['assessment'] or {}).get('decision') == 'no_action':
                            state = 'no_action'
                    locator = dict(state=state, session_id=row['id'], order_id=row['oid'])
                else:
                    record = self.relations.event(event)
                    locator = dict(state='not_started', session_id=None, order_id=None)
                locator.update(incident_id=event, mission_id=record['mission_id'], target_id=record['target_id'],
                               unavailable_reason=disabled)
            return [order(*parts, disabled) for parts in rows.values() if parts[0]['oid']], status, water, locator

    def boundary(self):
        """Snapshot exactly once at upgrade, prior to worker recovery or listener publication."""
        with self.snapshot() as (db, _, water):
            if db is None:
                return None
            active = set()
            for row in db.execute("""
                    SELECT s.id,s.pending,s.status,o.version FROM sessions s LEFT JOIN orders o ON o.sid=s.id
                    WHERE s.status IN ('waiting_evidence','needs_review','waiting_human')"""):
                pending = json.loads(row['pending'])
                if row['status'] == 'waiting_human':
                    consistent(row['version'] == pending['expected_version'])
                    key = 'V' + str(row['version'])
                else:
                    key = interrupt_key(pending['interrupt_id'])
                active.add('N-S-' + row['id'][6:] + '-' + key)
            return water, active
