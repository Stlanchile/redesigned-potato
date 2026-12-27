"""SQLite owns the dispatch fence. Only a newly committed intent may call the adapter."""
from contextlib import closing, contextmanager, ExitStack
from copy import deepcopy
from datetime import datetime, timedelta
import fcntl
import json
import re
import sqlite3
import threading

from roadwatch_missions.store import OPERATOR, canonical, identifier
from roadwatch_time import utc_now
from roadwatch_missions.linkage import linked
from .summary import REVIEWABLE, TIMEOUT, summary
from .gateway import Gateway
from .context import resolve, seed
from .simulation import (Adapter, ControlledSimulator, IndicatorVerifier, Simulator,
                         VALUES, Verifier, correlated, registry)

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


class Connection(sqlite3.Connection):
    """Retire simulation slots only after a successful commit."""


def finish(db, op, state, now, reason='outcome_unknown'):
    device = load(db, 'devices', op['proposal']['device_id'])
    cid = op['command']['command_id']
    if (op['state'] not in ACTIVE or device['outstanding'] != cid
            or op['authorization']['consumed_by'] != cid
            or device['device_id'] != op['command']['device_id']):
        return
    device.update(outstanding=None, hold=state in ('timed_out', 'unknown'))
    if state in ('verified', 'verification_failed'):
        device['reported'] = op['readback']['state']
    project(db, device)
    if state == 'timed_out':
        reason = TIMEOUT[op['state']]
    record(db, op, state, now)
    db.execute('INSERT INTO verification_summaries VALUES (?,?)',
               (op['operation_id'], canonical(summary(op, now, reason))))
    db.finished.append(op['command'])


class Operations:
    def __init__(self, path, evidence, clock=utc_now, adapter: Adapter | None = None, verifier: Verifier | None = None,
                 *, assessment=None, delayed: ControlledSimulator | None = None):
        self.path, self.evidence, self.clock = path, evidence, clock
        self.assessment = assessment
        self.adapter = adapter or Simulator()
        self.verifier = verifier or IndicatorVerifier()
        self.delayed = delayed
        self.gateway = Gateway(self._receive)
        self.closed = threading.Event()
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lifetime = threading.Condition()
        self._active = 0
        # Closing another descriptor for SQLite's own file can release its
        # process-wide record locks. Keep listener ownership on a sidecar.
        resolved = path.resolve()
        self._owner = resolved.with_name(resolved.name + '.lock').open('a+b')
        try:
            fcntl.flock(self._owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._initialize()
        except BaseException:
            self._owner.close()
            raise

    def close(self):
        with self._lifetime:
            self.closed.set()
            self._lifetime.wait_for(lambda: not self._active)
            if not self._owner.closed:
                try:
                    if self.delayed is not None:
                        self.delayed.close()
                finally:
                    self._owner.close()

    @contextmanager
    def _using_store(self):
        with self._lifetime:
            require(not self.closed.is_set(), 'storage_unavailable', 503)
            self._active += 1
        try:
            yield
        finally:
            with self._lifetime:
                self._active -= 1
                self._lifetime.notify_all()

    def _initialize(self):
        with self.transaction() as db:
            for table in ('devices', 'operations', 'commands', 'observations', 'verification_summaries'):
                db.execute(f'CREATE TABLE IF NOT EXISTS {table}(id TEXT PRIMARY KEY, body TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, request TEXT, response TEXT)')
            db.execute('CREATE TABLE IF NOT EXISTS events(id TEXT, seq INTEGER, body TEXT, PRIMARY KEY(id,seq))')
            db.execute('''CREATE TABLE IF NOT EXISTS device_reviews(
                id TEXT NOT NULL, seq INTEGER NOT NULL, review_id TEXT UNIQUE NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY(id,seq))''')
            for item in registry():
                db.execute('INSERT OR IGNORE INTO devices VALUES (?,?)', (item['device_id'], canonical(item)))
            self.sweep(db, restart=True)
        self.incident = None

    @contextmanager
    def transaction(self):
        with self._using_store(), self._transaction() as db:
            yield db

    @contextmanager
    def _transaction(self):
        with closing(sqlite3.connect(self.path, factory=Connection)) as db, db:
            db.finished = []
            db.execute('BEGIN IMMEDIATE')
            yield db
        if self.delayed is not None:
            for command in db.finished:
                self.delayed.release(command)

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
            finish(db, op, 'unknown' if restart else 'timed_out', now, 'restart_interrupted')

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
                if after is not None:
                    return events
                facts = None
                if op['state'] in (*REVIEWABLE, 'verified'):
                    row = db.execute('SELECT body FROM verification_summaries WHERE id=?', (oid,)).fetchone()
                    facts = json.loads(row[0]) if row else summary(op, events[-1]['at'])
                reviews = [json.loads(r[0]) for r in db.execute(
                    'SELECT body FROM device_reviews WHERE id=? ORDER BY seq', (oid,))]
                status = 'recorded' if reviews else 'pending' if op['state'] in REVIEWABLE else 'not_required'
                return dict(op, events=events, verification_summary=facts, reviews=reviews, review_status=status)
            require(filters.keys() <= {'device_id', 'incident_id'} and all(map(valid_id, filters.values())))
            where = ''.join(f" AND json_extract(body,'$.proposal.{k}')=?" for k in filters)
            rows = db.execute('SELECT body FROM operations WHERE 1' + where + ' ORDER BY rowid DESC LIMIT ?',
                              (*filters.values(), limit))
            return dict(operations=[json.loads(row[0]) for row in rows])

    def review(self, oid, data):
        require(isinstance(data, dict) and data.keys() == {
            'action_id', 'expected_revision', 'command_id', 'opinion', 'note'})
        aid, rev, cid = data['action_id'], data['expected_revision'], data['command_id']
        require(valid_id(aid) and valid_id(cid) and type(rev) in (int, float)
                and 0 < rev <= 9007199254740991 and int(rev) == rev)
        require(data['opinion'] in ('consistent', 'inconsistent', 'inconclusive')
                and isinstance(data['note'], str))
        # ECMAScript trim, including BOM but excluding U+0085.
        note = data['note'].strip('\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005'
                                  '\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
        require(1 <= len(note) <= 500 and not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]', note))
        request = canonical([oid, dict(data, note=note, expected_revision=int(rev))])
        with self.transaction() as db:
            prior = db.execute('SELECT request,response FROM receipts WHERE id=?', (aid,)).fetchone()
            if prior:
                require(prior[0] == request, 'action_conflict', 409)
                return json.loads(prior[1])
            op = load(db, 'operations', oid)
            require(op['state'] in REVIEWABLE, 'invalid_transition', 409)
            require(op['revision'] == rev, 'revision_conflict', 409)
            require(op['command']['command_id'] == cid, 'scope_conflict', 409)
            seq = db.execute('SELECT coalesce(max(seq),0)+1 FROM device_reviews WHERE id=?', (oid,)).fetchone()[0]
            review = dict(review_id=identifier('DREV'), sequence=seq, operation_id=oid, command_id=cid,
                          terminal_revision=op['revision'], actor=OPERATOR, at=self.clock(),
                          opinion=data['opinion'], note=note)
            body = canonical(review)
            db.execute('INSERT INTO device_reviews VALUES (?,?,?,?)', (oid, seq, review['review_id'], body))
            db.execute('INSERT INTO receipts VALUES (?,?,?)', (aid, request, body))
            return review

    def mutate(self, oid, data, *, enlist=None):
        with self._using_store():
            return self._mutate(oid, data, enlist=enlist)

    def _mutate(self, oid, data, *, enlist=None):
        validate(data, oid is None)
        data = dict(data, expected_revision=int(data['expected_revision']))
        request = canonical([oid, data])
        aid = data['action_id']
        with self._transaction() as db:
            self.sweep(db)
        # Keep managed evidence stable through the intent commit.
        with ExitStack() as locks, self._transaction() as db:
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
            if state in PENDING or state == 'dispatched':
                device = load(db, 'devices', proposal['device_id'])
                require(device['available'] and not device['hold'] and not device['outstanding']
                        and device['revision'] == proposal['expected_revision'], 'device_conflict', 409)
                guard = locks.enter_context(self.assessment()) if self.assessment else None
                evidence_db = locks.enter_context(self.evidence._db(write=True))
                context = resolve(self.evidence, evidence_db, proposal['incident_id'])
                require(context, 'invalid_evidence', 409)
                if context['mission'] and linked(evidence_db, proposal['incident_id']):
                    decision = guard(evidence_db, proposal['incident_id']) if guard else None
                    require(decision and decision['status'] == 'corroborated', 'assessment_blocked', 409)
                    context['assessment'] = decision
                if oid:
                    require(context == proposal['context'], 'scope_conflict', 409)
                scope = {k: device[k] for k in ('registration_revision', 'asset_id', 'catalog_version', 'capability')}
                if oid:
                    require(scope == proposal['scope'], 'device_conflict', 409)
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
                        and auth['actor'] == OPERATOR and auth['expires_at'] == proposal['expires_at']
                        and auth['decision'] == 'authorized' and auth['revision'] + 1 == op['revision']
                        and auth['at'] <= now < auth['expires_at'] and context == proposal['context']
                        and proposal['scope'] == scope and proposal['capability'] == scope['capability']['action']
                        and proposal['parameters'].keys() == {'indicator'}
                        and proposal['parameters']['indicator'] in VALUES, 'scope_conflict', 409)
                cid = auth['consumed_by'] = identifier('CMD')
                op['command'] = dict(command_id=cid, operation_id=oid, authorization_id=auth['authorization_id'],
                    device_id=device['device_id'], desired=proposal['parameters'], dispatched_at=now,
                    deadline=min(later(now, 30), auth['expires_at']))
                db.execute('INSERT INTO commands VALUES (?,?)', (cid, canonical(op['command'])))
                device.update(desired=proposal['parameters'], outstanding=cid)
                project(db, device)
            if enlist is not None:
                require(state == 'dispatched')
                enlist(db, op, now)
            record(db, op, state, now, OPERATOR, aid)
            db.execute('INSERT INTO receipts VALUES (?,?,?)', (aid, request, canonical(op)))
        if state == 'dispatched':
            self._deliver(deepcopy(op))
        return op

    def _current(self, db, intent):
        """Only the original intent may advance its own reservation."""
        command = intent['command']
        cid = command['command_id']
        op = load(db, 'operations', intent['operation_id'])
        if op['state'] not in ACTIVE or op.get('command') != command:
            return None
        proposal = intent['proposal']
        device = load(db, 'devices', command['device_id'])
        row = db.execute('SELECT body FROM commands WHERE id=?', (cid,)).fetchone()
        now = self.clock()
        if now >= command['deadline']:
            finish(db, op, 'timed_out', now)
            return None
        if (not row or row[0] != canonical(command)
                or op['operation_id'] != command['operation_id']
                or op['proposal'] != proposal or op['authorization'] != intent['authorization']
                or device['device_id'] != command['device_id'] or device['outstanding'] != cid
                or device['revision'] != proposal['expected_revision'] + 1
                or device['desired'] != command['desired'] or device['hold'] or not device['available']
                or device['provenance'] != 'simulation'
                or any(device.get(k) != v for k, v in proposal['scope'].items())):
            finish(db, op, 'unknown', now)
            return None
        return op

    def _deliver(self, intent):
        with self._transaction() as db:
            if self._current(db, intent) != intent:
                return
        self.gateway.dispatch(intent, self.clock, self.adapter, self.delayed)

    def _receive(self, intent, kind, payload):
        try:
            with self._using_store():
                try:
                    # Detach nested values and reject non-wire objects before locking.
                    try:
                        raw = canonical(payload)
                        raw.encode('utf-8')
                        payload = json.loads(raw)
                    except Exception:
                        payload = {'error': 'non_json_response'}
                    with self._transaction() as db:
                        reading = self._apply(db, intent, kind, payload)
                    if reading is not None:
                        self._verify(intent, reading)
                except (sqlite3.Error, OSError, Problem):
                    # A failed transaction has rolled back. Never repeat delivery.
                    with self._transaction() as db:
                        op = self._current(db, intent)
                        if op:
                            self._end(db, op, 'unknown')
        except (sqlite3.Error, OSError, Problem):
            # Closed instances cannot recover. Persistent faults await sweep/restart.
            return

    def _end(self, db, op, state, reason='outcome_unknown'):
        now = self.clock()
        if now >= op['command']['deadline']:
            state = 'timed_out'
            op.pop('verification', None)
        finish(db, op, state, now, reason)

    def _apply(self, db, intent, kind, payload):
        command = intent['command']
        cid = command['command_id']
        op = self._current(db, intent)
        row = db.execute('SELECT body FROM observations WHERE id=?', (cid,)).fetchone()
        raw = json.loads(row[0]) if row else dict(ack=None, reading=None)

        def note(reason):
            notes = raw.setdefault('exceptions', [])
            if len(notes) < 8:
                notes.append(dict(kind=kind, reason=reason, at=self.clock()))
                save(db, 'observations', cid, raw)

        if not op:
            note('late')
            return
        if kind in ('uncertain', 'delivery_error'):
            note(kind)
            reason = 'reported_uncertain' if kind == 'uncertain' else 'outcome_unknown'
            return self._end(db, op, 'unknown', reason)
        now = self.clock()
        if now >= command['deadline']:
            return finish(db, op, 'timed_out', now)
        data = payload if isinstance(payload, dict) else {}
        identity = dict(command_id=cid, operation_id=command['operation_id'],
                        authorization_id=command['authorization_id'], device_id=command['device_id'],
                        incident_id=op['proposal']['incident_id'])
        related = all(data.get(k, v) == v for k, v in identity.items())
        if kind == 'ack':
            ack = {k: data.get(k) for k in ('at', 'accepted', 'command_id')}
            reason = None
            if not related:
                reason = 'correlation_mismatch'
            elif not ack['command_id'] or type(ack['accepted']) is not bool:
                reason = 'invalid_ack'
            elif not correlated(ack['at'], command['dispatched_at'], now):
                reason = 'invalid_timestamp'
            if 'acknowledgment' in op:
                if not reason and ack == op['acknowledgment']:
                    return
                note('conflicting_ack')
                return self._end(db, op, 'unknown', 'conflicting_ack')
            raw['ack'] = payload
            save(db, 'observations', cid, raw)
            if reason:
                return self._end(db, op, 'unknown', reason)
            op['acknowledgment'] = ack
            if not ack['accepted']:
                return self._end(db, op, 'failed', 'device_refused')
            return record(db, op, 'acknowledged', now)

        reading = {k: data.get(k) for k in
                   ('command_id', 'device_id', 'quality', 'source', 'observed_at', 'state')}
        policy = IndicatorVerifier()
        reason = policy.diagnose(command, reading, now) if related else 'correlation_mismatch'
        valid = reason in ('match', 'mismatch')
        if op['state'] == 'readback_received':
            if not valid or reading != op['readback']:
                note('conflicting_readback')
                self._end(db, op, 'unknown', 'conflicting_readback')
            return
        if valid:
            # At most one early timestamp for each of three indicator values.
            early = raw.setdefault('early', {})
            value = reading['state']['indicator']
            observed = reading['observed_at']
            if observed <= early.get(value, ''):
                return
            if op['state'] == 'dispatched':
                early[value] = observed
                save(db, 'observations', cid, raw)
                note('early')
                return
            valid = observed >= op['acknowledgment']['at']
            if not valid:
                reason = 'invalid_timestamp'
        raw['reading'] = payload
        save(db, 'observations', cid, raw)
        if not valid:
            op['verification'] = policy.verify(command, None, now)
            return self._end(db, op, 'unknown', reason)
        op['readback'] = reading
        record(db, op, 'readback_received', now)
        return reading

    def _verify(self, intent, reading):
        command = intent['command']
        now = self.clock()
        expected = IndicatorVerifier().verify(command, reading, now)
        try:
            candidate = self.verifier.verify(deepcopy(command), deepcopy(reading), now)
        except Exception:
            reason = 'verifier_error'
            valid = False
        else:
            reason = 'verifier_inconsistent'
            try:
                valid = type(candidate) is dict and canonical(candidate) == canonical(expected)
            except Exception:
                valid = False
        with self._transaction() as db:
            op = self._current(db, intent)
            if not op or op['state'] != 'readback_received':
                return
            if not valid or op['readback'] != reading:
                expected = IndicatorVerifier().verify(command, None, now)
            op['verification'] = expected
            self._end(db, op, expected['result'], expected['reason'] if expected['result'] != 'unknown' else reason)
