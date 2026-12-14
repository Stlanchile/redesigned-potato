"""SQLite owns the dispatch fence. Only a newly committed intent may call the adapter."""
from contextlib import closing, contextmanager, ExitStack
from copy import deepcopy
from datetime import datetime, timedelta
import json
import re
import sqlite3
import threading

from roadwatch_missions.store import OPERATOR, canonical, identifier
from roadwatch_time import utc_now
from .context import resolve, seed
from .simulation import Adapter, Verifier, registry, Simulator, IndicatorVerifier, VALUES, correlated

PENDING = ('proposed', 'pending_authorization', 'authorized')
ACTIVE = ('dispatched', 'acknowledged', 'readback_received')
TRANSITIONS = {'submit': ('proposed', 'pending_authorization'),
               'authorize': ('pending_authorization', 'authorized'),
               'reject': ('pending_authorization', 'rejected'),
               'revoke': ('authorized', 'revoked'),
               'dispatch': ('authorized', 'dispatched')}


class Problem(Exception):
    def __init__(self, code, status=409):
        self.code, self.status = code, status
        super().__init__(code)


def require(condition, code='invalid_request', status=400):
    if not condition:
        raise Problem(code, status)


def valid_id(value):
    return isinstance(value, str) and re.fullmatch('[A-Za-z0-9_.:-]{1,100}', value)


def validate(data, creating):
    keys = {'device_id', 'incident_id', 'capability', 'parameters'} if creating else {'action'}
    require(isinstance(data, dict) and data.keys() == keys | {'action_id', 'expected_revision'})
    revision = data['expected_revision']
    require(valid_id(data['action_id']) and type(revision) in (int, float)
            and 0 < revision <= 9007199254740991 and int(revision) == revision)
    if creating:
        params = data['parameters']
        require(valid_id(data['device_id']) and valid_id(data['incident_id'])
                and data['capability'] == 'set_indicator' and isinstance(params, dict)
                and params.keys() == {'indicator'} and params['indicator'] in VALUES)
    else:
        require(isinstance(data['action'], str) and data['action'] in TRANSITIONS)


def later(now, seconds):
    return (datetime.fromisoformat(now) + timedelta(seconds=seconds)).isoformat(
        timespec='milliseconds').replace('+00:00', 'Z')


def load(db, table, key):
    row = db.execute(f'SELECT body FROM {table} WHERE id=?', (key,)).fetchone()
    require(row, 'not_found', 404)
    return json.loads(row[0])


def save(db, table, key, value):
    db.execute(f'INSERT INTO {table} VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
               (key, canonical(value)))


def record(db, op, state, now, actor='simulator', action_id=None):
    oid = op['operation_id']
    op['revision'] += 1
    event = dict(operation_id=oid, sequence=op['revision'], event_id=f"{oid}/{op['revision']}",
                 at=now, actor=actor, previous=op.get('state'), state=state, action_id=action_id,
                 command_id=(op.get('command') or {}).get('command_id'), provenance='simulation',
                 device_id=op['proposal']['device_id'], incident_id=op['proposal']['incident_id'])
    db.execute('INSERT INTO events VALUES (?,?,?)', (oid, op['revision'], canonical(event)))
    op['state'] = state
    save(db, 'operations', oid, op)


def project(db, device):
    device['revision'] += 1
    save(db, 'devices', device['device_id'], device)


def finish(db, op, state, now):
    device = load(db, 'devices', op['proposal']['device_id'])
    device.update(outstanding=None, hold=state in ('timed_out', 'unknown'))
    if state in ('verified', 'verification_failed'):
        device['reported'] = op['readback']['state']
    project(db, device)
    record(db, op, state, now)


class Operations:
    def __init__(self, path, evidence, clock=utc_now, adapter: Adapter | None = None, verifier: Verifier | None = None):
        self.path, self.evidence, self.clock = path, evidence, clock
        self.adapter = adapter or Simulator()
        self.verifier = verifier or IndicatorVerifier()
        self.closed = threading.Event()
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.transaction() as db:
            for table in ('devices', 'operations', 'commands', 'observations'):
                db.execute(f'CREATE TABLE IF NOT EXISTS {table}(id TEXT PRIMARY KEY, body TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, request TEXT, response TEXT)')
            db.execute('CREATE TABLE IF NOT EXISTS events(id TEXT, seq INTEGER, body TEXT, PRIMARY KEY(id,seq))')
            for item in registry():
                db.execute('INSERT OR IGNORE INTO devices VALUES (?,?)', (item['device_id'], canonical(item)))
            self.sweep(db, restart=True)
        self.incident = None

    @contextmanager
    def transaction(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            yield db

    def sweep(self, db, restart=False):
        now = self.clock()
        rows = db.execute("""SELECT body FROM operations WHERE json_extract(body,'$.state')
            IN ('proposed','pending_authorization','authorized','dispatched','acknowledged','readback_received')""")
        for row in rows.fetchall():
            op = json.loads(row[0])
            self.advance(db, op, now, restart)

    @staticmethod
    def advance(db, op, now, restart=False):
        if op['state'] in PENDING and now >= op['proposal']['expires_at']:
            record(db, op, 'expired', now, 'clock')
        elif op['state'] in ACTIVE and (restart or now >= op['command']['deadline']):
            finish(db, op, 'unknown' if restart else 'timed_out', now)

    def read(self, oid=None, *, devices=False, after=None, limit=25, **filters):
        with self.transaction() as db:
            if not oid:
                self.sweep(db)
            if devices:
                if self.incident is None:
                    self.incident = seed(self.evidence)
                return dict(incident_id=self.incident, devices=[
                    json.loads(r[0]) for r in db.execute('SELECT body FROM devices ORDER BY rowid')])
            if oid:
                op = load(db, 'operations', oid)
                self.advance(db, op, self.clock())
                events = [json.loads(r[0]) for r in db.execute(
                    'SELECT body FROM events WHERE id=? AND seq>? ORDER BY seq', (oid, after or 0))]
                return events if after is not None else dict(op, events=events)
            require(filters.keys() <= {'device_id', 'incident_id'} and all(map(valid_id, filters.values())))
            where = ''.join(f" AND json_extract(body,'$.proposal.{k}')=?" for k in filters)
            rows = db.execute('SELECT body FROM operations WHERE 1' + where + ' ORDER BY rowid DESC LIMIT ?',
                              (*filters.values(), limit))
            return dict(operations=[json.loads(row[0]) for row in rows])

    def mutate(self, oid, data):
        validate(data, oid is None)
        data = dict(data, expected_revision=int(data['expected_revision']))
        request = canonical([oid, data])
        aid = data['action_id']
        with self.transaction() as db:
            self.sweep(db)
        # Keep managed evidence stable through the intent commit.
        with ExitStack() as locks, self.transaction() as db:
            prior = db.execute('SELECT request,response FROM receipts WHERE id=?', (aid,)).fetchone()
            if prior:
                require(prior[0] == request, 'action_conflict', 409)
                return json.loads(prior[1])
            if oid is None:
                op = dict(operation_id=identifier('DOP'), revision=0, provenance='simulation',
                          proposal={k: v for k, v in data.items() if k != 'action_id'})
                state = 'proposed'
            else:
                op = load(db, 'operations', oid)
                before, state = TRANSITIONS[data['action']]
                require(op['state'] != 'expired', 'expired', 409)
                require(op['revision'] == data['expected_revision'], 'revision_conflict', 409)
                require(op['state'] == before, 'invalid_transition', 409)
            proposal = op['proposal']
            if state in ('proposed', 'dispatched'):
                device = load(db, 'devices', proposal['device_id'])
                require(device['available'] and not device['hold'] and not device['outstanding']
                        and device['revision'] == proposal['expected_revision'], 'device_conflict', 409)
                evidence_db = locks.enter_context(self.evidence._db(write=True))
                context = resolve(self.evidence, evidence_db, proposal['incident_id'])
                require(context, 'invalid_evidence', 409)
                scope = {k: device[k] for k in ('registration_revision', 'asset_id', 'catalog_version', 'capability')}
                registration = next((item for item in registry() if item['device_id'] == proposal['device_id']), None)
                require(registration and registration['available'] and device['device_id'] == proposal['device_id']
                        and device['provenance'] == 'simulation' and all(registration[k] == scope[k] for k in scope),
                        'device_conflict', 409)
            now = self.clock()
            if oid and now >= proposal['expires_at']:
                record(db, op, 'expired', now, 'clock')
                db.commit()
                raise Problem('expired')
            if state == 'proposed':
                proposal.update(context=context, scope=scope, expires_at=later(now, 300))
            if state in ('authorized', 'rejected'):
                op['authorization'] = dict(authorization_id=identifier('AUTH'), actor=OPERATOR,
                    decision=state, operation_id=oid, revision=op['revision'], proposal=proposal,
                    at=now, expires_at=proposal['expires_at'], consumed_by=None)
            if state == 'dispatched':
                auth = op['authorization']
                require(auth['operation_id'] == oid and auth['proposal'] == proposal and not auth['consumed_by']
                        and auth['decision'] == 'authorized' and auth['revision'] + 1 == op['revision']
                        and auth['at'] <= now < auth['expires_at'] and context == proposal['context']
                        and proposal['scope'] == scope and proposal['capability'] == scope['capability']['action']
                        and proposal['parameters'].keys() == {'indicator'}
                        and proposal['parameters']['indicator'] in VALUES, 'scope_conflict', 409)
                cid = auth['consumed_by'] = identifier('CMD')
                op['command'] = dict(command_id=cid, operation_id=oid, authorization_id=auth['authorization_id'],
                    device_id=device['device_id'], desired=proposal['parameters'], dispatched_at=now,
                    deadline=min(later(now, 30), auth['expires_at']))
                save(db, 'commands', cid, op['command'])
                device.update(desired=proposal['parameters'], outstanding=cid)
                project(db, device)
            record(db, op, state, now, OPERATOR, aid)
            db.execute('INSERT INTO receipts VALUES (?,?,?)', (aid, request, canonical(op)))
        if state == 'dispatched':
            self._deliver(op['command'])
        return op

    def _deliver(self, command):
        try:
            ack, reading = self.adapter.execute(deepcopy(command), self.clock)
        except Exception:
            ack = reading = None  # Delivery may have happened. Never retry.
        with self.transaction() as db:
            op = load(db, 'operations', command['operation_id'])
            now = self.clock()
            if op['state'] != 'dispatched':
                return
            # Keep adapter diagnostics separate from public operations and receipts.
            try:
                raw = json.dumps(dict(ack=ack, reading=reading), allow_nan=False)
            except (ValueError, TypeError, RecursionError):
                raw = json.dumps(dict(error='non_json_response'))
            db.execute('INSERT INTO observations VALUES (?,?)', (command['command_id'], raw))
            if now >= command['deadline']:
                return finish(db, op, 'timed_out', now)
            if (not isinstance(ack, dict) or ack.get('command_id') != command['command_id']
                    or type(ack.get('accepted')) is not bool
                    or not correlated(ack.get('at'), command['dispatched_at'], now)):
                return finish(db, op, 'unknown', now)
            op['acknowledgment'] = {k: ack[k] for k in ('at', 'accepted', 'command_id')}
            if not ack['accepted']:
                return finish(db, op, 'failed', now)
            record(db, op, 'acknowledged', now)
            if reading is None:
                return
            if isinstance(reading, dict):
                reading = {k: reading.get(k) for k in
                           ('command_id', 'device_id', 'quality', 'source', 'observed_at', 'state')}
            op['verification'] = self.verifier.verify(command, reading, now)
            if op['verification']['result'] != 'unknown':
                op['readback'] = reading
                record(db, op, 'readback_received', now)
            finish(db, op, op['verification']['result'], now)
