"""One server owns a runtime directory. SQLite journals committed business turns."""

import fcntl
import json
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager
from dataclasses import asdict
from pathlib import Path
from uuid import uuid4

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.types import Command
from langsmith import tracing_context

from evidence_store import EvidenceImageError, InvalidEvidence
from incident_agents.contracts import ContractError, Message, instant, reply
from roadwatch_config import load
from roadwatch_config.provider import allowed
from roadwatch_missions.store import binding
from roadwatch_missions.assessment import current_plan
from roadwatch_sensors import SensorService, correlate
from roadwatch_spatial import SpatialService
from roadwatch_time import utc_now

from .evidence import observations
from .graph import build_graph, initial_state
from .knowledge import STALE, decision_valid, governed, projection
from .provider import ModelError, Multimodal
from .tools import build_registry


class Conflict(ValueError):
    def __init__(self, message, reason='STATE_CONFLICT'):
        self.reason = reason
        super().__init__(message)


class InvalidAction(ValueError):
    pass


class RuntimeClosed(RuntimeError):
    pass


class MissingResource(KeyError):
    pass


def limits(settings=None):
    s = settings or load()
    return {
        'evidence': s['langgraph.max_evidence_rounds'],
        'knowledge': s['langgraph.max_knowledge_rounds'],
        'model': s['langgraph.max_model_calls'],
        'image_bytes': s['model.max_image_bytes'],
        'tools': s['langgraph.max_tool_calls'],
        'steps': s['langgraph.max_graph_steps'],
        'seconds': s['langgraph.max_active_seconds'],
        'evidence_items': s['langgraph.max_evidence_items'],
    }


class Runtime:
    def __init__(self, root, evidence, rag, models=None, settings=None, robot=None, *,
                 local_embedding=False, before_recovery=None):
        self.settings = settings or load()
        root = Path(root)
        self.path = root / 'operations.sqlite3'
        self.evidence, self.rag, self.models = evidence, rag, models
        self.spatial = SpatialService(self.settings, evidence)
        self.sensors = SensorService(evidence, self.spatial) if self.settings['sensors.enabled'] else None
        self.lock = threading.RLock()
        self.active = set()
        self.closed = False
        self._resources = ExitStack()
        try:
            root.mkdir(exist_ok=True, parents=True)
            self.owner = (root / 'runtime.lock').open('a')
            self._resources.callback(self.owner.close)
            fcntl.flock(self.owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._initialize(root, robot, before_recovery)
        except BaseException as error:
            try:
                self.close()
            except BaseException as cleanup_error:
                error.add_note(f'Runtime cleanup failed: {cleanup_error!r}')
            raise

    def _initialize(self, root, robot, before_recovery):
        with self.db() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,incident TEXT UNIQUE,initial TEXT,
                status TEXT, pending TEXT, error TEXT, calls INTEGER DEFAULT 0, steps INTEGER DEFAULT 0,
                active_seconds REAL DEFAULT 0, node_start REAL);
            CREATE TABLE IF NOT EXISTS events(sid TEXT,seq INTEGER,at TEXT,type TEXT,payload TEXT,
                PRIMARY KEY(sid,seq));
            CREATE INDEX IF NOT EXISTS dispatch_facts_v1 ON events(sid,type,seq);
            CREATE INDEX IF NOT EXISTS dispatch_inbox_v1 ON events(type,sid,seq)
                WHERE type IN ('workorder.created','workorder.updated','approval.required');
            CREATE TABLE IF NOT EXISTS turns(sid TEXT,input TEXT,node TEXT,result TEXT,
                PRIMARY KEY(sid,input,node));
            CREATE TABLE IF NOT EXISTS messages(sid TEXT,id TEXT,body TEXT,PRIMARY KEY(sid,id));
            CREATE TABLE IF NOT EXISTS orders(sid TEXT PRIMARY KEY,version INTEGER,body TEXT);
            CREATE TABLE IF NOT EXISTS reports(sid TEXT PRIMARY KEY,body TEXT);
            CREATE TABLE IF NOT EXISTS actions(sid TEXT,id TEXT,body TEXT,interrupt TEXT,command TEXT,
                PRIMARY KEY(sid,id), UNIQUE(sid,interrupt));
            """)
        self.conn = sqlite3.connect(root / 'checkpoints.sqlite3', check_same_thread=False)
        self._resources.callback(self.conn.close)
        # local_embedding remains accepted for older callers. Both retrieval contracts use local FTS5.
        self.registry = build_registry(self, robot, self, sensors=self.sensors)
        self.graph = build_graph(self, SqliteSaver(self.conn))
        # An upgrading listener may only take its cutoff after acquiring runtime.lock.
        if before_recovery:
            before_recovery()
        with self.db() as db:
            # Charge unfinished execution up to the configured budget after abrupt shutdown.
            db.execute(
                'UPDATE sessions SET active_seconds=active_seconds+max(0,?-node_start),node_start=NULL WHERE node_start IS NOT NULL',
                (time.time(),),
            )
            recover = db.execute("SELECT id FROM sessions WHERE status IN ('queued','running')").fetchall()
            for row in recover:
                self.close_attempts(db, row['id'], 'interrupted')
        self.pool = ThreadPoolExecutor(self.settings["swarm.workers"], thread_name_prefix='roadwatch')
        self._resources.callback(self.pool.shutdown, wait=True)
        for row in recover:
            self.schedule(row['id'])

    @contextmanager
    def db(self, write=False):
        with closing(sqlite3.connect(self.path, timeout=10)) as conn:
            conn.row_factory = sqlite3.Row
            if write:
                conn.execute('BEGIN IMMEDIATE')
            with conn:
                yield conn

    @staticmethod
    def emit(db, sid, kind, payload):
        db.execute(
            'INSERT INTO events SELECT ?,coalesce(max(seq),0)+1,?,?,? FROM events WHERE sid=?',
            (sid, utc_now(), kind, json.dumps(payload), sid),
        )

    @staticmethod
    def row(db, sid):
        row = db.execute('SELECT * FROM sessions WHERE id=?', (sid,)).fetchone()
        if not row:
            raise MissingResource('未知会话')
        return row

    def create_session(self, incident):
        record = self.evidence.incident_record(incident)
        if not record:
            raise MissingResource('需要已上报的机器人证据事件')
        if not self.models:
            for name in ('analysis', 'summarize'):
                Multimodal(name, None, settings=self.settings)
        sid = 'SWARM-' + uuid4().hex
        state = initial_state(sid, record, limits(self.settings))
        state['knowledge_policy'] = 2
        with self.db(True) as db:
            existing = db.execute('SELECT id FROM sessions WHERE incident=?', (incident,)).fetchone()
            if existing:
                return existing['id']
            if record.get('managed'):
                with self.evidence._db() as captures:
                    bound = binding(captures, incident)
                if (not bound or bound['evidence_id'] != record['evidence_id']
                        or bound['target_id'] != state['location']
                        or bound['mission_id'] != record['mission_id']
                        or (bound['mode'] == 'exercise') != state['fixture']):
                    raise Conflict('任务证据关联无效', 'EVIDENCE_CONFLICT')
                self.evidence._read_original(record)
                state['mission_binding'] = bound
            pin = self.spatial.pin(record)
            if pin:
                state['spatial_pin'] = pin
            if self.sensors:
                sensor_pin = self.sensors.pin(record)
                if sensor_pin:
                    state['sensor_pin'] = sensor_pin
            db.execute(
                "INSERT INTO sessions(id,incident,initial,status) VALUES(?,?,?,'queued')",
                (sid, incident, json.dumps(state)),
            )
            self.emit(
                db,
                sid,
                'session.created',
                {
                    'execution': 'mock_model' if self.models else 'real_model',
                    **{
                        k: record[k]
                        for k in (
                            'source_type',
                            'robot_id',
                            'mission_id',
                            'inspection_point_id',
                            'evidence_id',
                        )
                    },
                },
            )
            self.message(db, sid, state['messages'][0])
        self.schedule(sid)
        return sid

    def get_session(self, sid):
        with self.db() as db:
            row = self.row(db, sid)
            order = db.execute('SELECT version,body FROM orders WHERE sid=?', (sid,)).fetchone()
            report = db.execute('SELECT 1 FROM reports WHERE sid=?', (sid,)).fetchone()
            lesson = db.execute(
                "SELECT result FROM turns WHERE sid=? AND node='submit_lesson'", (sid,)
            ).fetchone()
            return dict(
                session_id=sid,
                incident_id=row['incident'],
                mission_binding=json.loads(row['initial']).get('mission_binding'),
                status=row['status'],
                pending_action=json.loads(row['pending'] or 'null'),
                error=row['error'],
                work_order=json.loads(order['body']) if order else None,
                work_order_version=order['version'] if order else None,
                report_id='RPT-' + sid if report else None,
                lesson_id=json.loads(lesson[0])['lesson_id'] if lesson else None,
            )

    def list_sessions(self):
        with self.db() as db:
            return [
                dict(row)
                for row in db.execute(
                    'SELECT id AS session_id,incident AS incident_id,status FROM sessions ORDER BY rowid DESC'
                )
            ]

    def records(self, sid, table):
        with self.db() as db:
            self.row(db, sid)
            if table == 'report':
                row = db.execute('SELECT body FROM reports WHERE sid=?', (sid,)).fetchone()
                if not row:
                    raise MissingResource('报告尚未生成')
                return json.loads(row[0])
            return [
                json.loads(row[0])
                for row in db.execute('SELECT body FROM messages WHERE sid=? ORDER BY rowid', (sid,))
            ]

    def session_spatial(self, sid, grid):
        from roadwatch_spatial import spatial_response
        with self.db() as db:
            state = json.loads(self.row(db, sid)['initial'])
        return spatial_response(grid=grid, state=state, service=self.spatial, freshness=self.spatial.freshness)

    def poll_events(self, sid, after):
        with self.lock:
            if self.closed:
                return None
            return self.events(sid, after)

    def incident_for(self, evidence_id):
        record = self.evidence.get(evidence_id)
        if not record or not record['event_id']:
            raise MissingResource('证据尚未上报')
        return record['event_id']

    def events(self, sid, after):
        with self.db() as db:
            session = self.row(db, sid)
            provenance = json.loads(
                db.execute(
                    "SELECT payload FROM events WHERE sid=? AND type='session.created' LIMIT 1", (sid,)
                ).fetchone()[0]
            )
            return [
                dict(
                    provenance={
                        'execution': provenance['execution'],
                        'evidence': provenance['source_type'],
                    },
                    schema_version=1,
                    session_id=sid,
                    incident_id=session['incident'],
                    sequence=row['seq'],
                    event_id=f'{sid}/{row["seq"]}',
                    timestamp=row['at'],
                    type=row['type'],
                    payload=json.loads(row['payload']),
                )
                for row in db.execute(
                    'SELECT * FROM events WHERE sid=? AND seq>? ORDER BY seq LIMIT 200', (sid, after)
                )
            ]

    def message(self, db, sid, msg):
        inserted = db.execute(
            'INSERT OR IGNORE INTO messages VALUES(?,?,?)', (sid, msg['id'], json.dumps(msg))
        ).rowcount
        if not inserted:
            return
        self.emit(db, sid, 'agent.message', msg)
        self.emit(db, sid, 'agent.handoff', {k: msg[k] for k in ('id', 'sender', 'recipient', 'kind')})
        kind = msg['kind']
        data = msg['payload']
        if kind == 'work_order':
            version = len(data['receipts']) + 1
            db.execute('INSERT OR REPLACE INTO orders VALUES(?,?,?)', (sid, version, json.dumps(data)))
            self.emit(db, sid, 'workorder.created' if version == 1 else 'workorder.updated', data)
        elif kind == 'incident_report':
            db.execute('INSERT INTO reports VALUES(?,?)', (sid, json.dumps(data)))
            self.emit(db, sid, 'report.created', {'message_id': msg['id']})
        elif kind == 'evidence_bundle':
            for record in data['observations']:
                self.emit(db, sid, 'evidence.loaded', record)
            for gap in data['gaps']:
                self.emit(db, sid, 'evidence.unavailable', gap)
        elif kind == 'knowledge_result':
            self.emit(
                db,
                sid,
                'knowledge.retrieved' if data['excerpts'] else 'knowledge.unavailable',
                {**data, 'detail': msg['text']},
            )
        elif kind in ('knowledge_request', 'evidence_request'):
            self.emit(db, sid, kind.replace('_request', '.requested'), data)

    def observations(self, state):
        return observations(self.evidence, state)

    @staticmethod
    def _remaining(db, state):
        used = db.execute(
            "SELECT count(*) FROM events WHERE sid=? AND type='tool.started'", (state['session_id'],)
        ).fetchone()[0]
        return max(0, state['limits'].get('tools', 16) - used)

    def remaining_tools(self, state):
        with self.db() as db:
            return self._remaining(db, state)

    def start_tool(self, state, payload):
        sid = state['session_id']
        with self.db(True) as db:
            row = self.row(db, sid)
            if row['status'] != 'running' or row['node_start'] is None or row['incident'] != state['incident_id']:
                raise Conflict('会话未运行')
            if row['active_seconds'] + time.time() - row['node_start'] >= state['limits']['seconds']:
                reason = '执行时间预算已用完'
            elif not self._remaining(db, state):
                reason = '工具调用预算已用完'
            else:
                self.emit(db, sid, 'tool.started', payload)
                return
            self.emit(db, sid, 'tool.rejected', dict(payload, outcome='denied', reason='budget',
                                                    duration_ms=0, summary=reason))
        raise ContractError(reason)

    def close_attempts(self, db, sid, reason):
        # A committed terminal and its owning turn always share one transaction.
        pending = {}
        for at, kind, raw in db.execute(
            "SELECT at,type,payload FROM events WHERE sid=? AND type LIKE 'tool.%' ORDER BY seq", (sid,)
        ):
            data = json.loads(raw)
            key = data.get('call_id', data['tool'])
            if kind == 'tool.started':
                pending[key] = (at, data)
            else:
                pending.pop(key, None)
        for at, data in pending.values():
            elapsed = max(0, round((instant(utc_now()) - instant(at)).total_seconds() * 1000))
            self.emit(db, sid, 'tool.failed', dict(data, duration_ms=elapsed, outcome='failed',
                                                  summary='调用未完成', reason=reason))

    def model(self, name, state):
        sid = state['session_id']

        def audit(event, data):
            with self.db(True) as db:
                row = self.row(db, sid)
                if row['status'] != 'running':
                    raise Conflict('会话未运行')
                if event == 'started':
                    remaining = state['limits']['seconds'] - row['active_seconds'] - (time.time() - row['node_start'])
                    if (row['calls'] >= state['limits']['model'] or
                            remaining <= 0):
                        raise ModelError('execution_budget_exceeded', '模型预算已用完')
                    db.execute('UPDATE sessions SET calls=calls+1 WHERE id=?', (sid,))
                self.emit(db, sid, 'model.' + event, {'agent': name, **data})
                if event == 'started':
                    return remaining

        if self.models:
            def local(instructions, inputs, schema, images):
                audit('started', {'model': 'mock_model'})
                with projection(self, state, inputs) as safe:
                    model = self.models(name, state)
                return model(instructions, safe, schema, images)
            return local

        settings = self.settings
        endpoint = settings['model.base_url'].rstrip('/')

        def project(inputs):
            # A new trusted destination cannot authorize a pending retry to the old one.
            if self.settings['model.base_url'].rstrip('/') != endpoint or not allowed(self.settings, 'model'):
                raise ModelError('data_policy_denied')
            return projection(self, state, inputs)

        return Multimodal(name, audit, settings=settings, project=project)

    def run(self, name, state, fn):
        # A cancellation and the external lesson insert must have a definite order.
        if name == 'submit_lesson':
            with self.lock:
                return self._run_turn(name, state, fn)
        return self._run_turn(name, state, fn)

    def _run_turn(self, name, state, fn):
        sid, mid = state['session_id'], state['messages'][-1]['id']
        with self.db(True) as db:
            row = self.row(db, sid)
            if row['status'] != 'running':
                raise Conflict('会话未运行')
            cached = db.execute(
                'SELECT result FROM turns WHERE sid=? AND input=? AND node=?', (sid, mid, name)
            ).fetchone()
            if cached:
                return json.loads(cached[0])
            if name == 'submit_lesson':
                candidate = state['messages'][-1]['payload']['lesson_candidate']
                lesson_id = self.rag().matching_lesson(candidate)
                if lesson_id:
                    result = dict(lesson_id=lesson_id)
                    self.emit(db, sid, 'lesson.pending_review', result)
                    db.execute('INSERT INTO turns VALUES(?,?,?,?)', (sid, mid, name, json.dumps(result)))
                    self.emit(db, sid, 'agent.completed', {'agent': name})
                    return result
            if (
                row['steps'] >= state['limits']['steps']
                or row['active_seconds'] >= state['limits']['seconds']
            ):
                raise ContractError('执行预算已用完')
            db.execute('UPDATE sessions SET steps=steps+1,node_start=? WHERE id=?', (time.time(), sid))
            self.emit(db, sid, 'agent.started', {'agent': name})
        try:
            result = fn()
            with ExitStack() as locks, self.db(True) as db:
                if name in ('analysis', 'handle'):
                    latest = result['messages'][-1]
                    payload = latest['payload']
                    if (latest['kind'] in ('plan', 'no_action') or
                            latest['kind'] == 'work_order' and payload['status'] in ('draft','approved','resolved')):
                        plan = payload.get('plan', payload)
                        if ((governed(state) and not decision_valid(self, locks, state, plan))
                                or not current_plan(self.evidence, locks, state, plan,
                                    receipts=payload.get('receipts') if payload.get('status') == 'resolved' else None)):
                            review = reply(Message(**state['messages'][-1]), 'operator', 'needs_review', STALE,
                                           dict(severity='unassessed', evidence_refs=[], gaps=['stale_guidance']))
                            result.update(messages=[*state['messages'], asdict(review)], review_reason=STALE)
                row = self.row(db, sid)
                if row['status'] != 'running':
                    raise Conflict('会话已取消')
                # start_tool checks the deadline before dispatch. Once the terminal
                # lesson write commits in the RAG store, we must journal its receipt.
                if (
                    name != 'submit_lesson'
                    and row['active_seconds'] + time.time() - row['node_start'] > state['limits']['seconds']
                ):
                    raise ContractError('执行时间预算已用完')
                for kind, event in result.pop('_tool_events', ()):
                    self.emit(db, sid, kind, event)
                for msg in result.get('messages', []):
                    self.message(db, sid, msg)
                if 'lesson_id' in result:
                    self.emit(db, sid, 'lesson.pending_review', {'lesson_id': result['lesson_id']})
                db.execute('INSERT INTO turns VALUES(?,?,?,?)', (sid, mid, name, json.dumps(result)))
                if name in ('analysis', 'summarize'):
                    self.emit(db, sid, 'agent.validated', {'agent': name, 'decision': result['messages'][-1]['kind'],
                              'references_checked': bool(result['messages'][-1]['payload'].get('evidence_refs'))})
                self.emit(db, sid, 'agent.completed', {'agent': name})
            return result
        except Exception as exc:
            with self.db(True) as db:
                if self.row(db, sid)['status'] == 'running':
                    self.emit(db, sid, 'agent.failed', {'agent': name, 'error': getattr(exc, 'category', type(exc).__name__)})
                    reason = 'evidence_integrity' if isinstance(exc, EvidenceImageError) else 'turn_failed'
                    self.close_attempts(db, sid, reason)
            raise
        finally:
            with self.db(True) as db:
                db.execute(
                    'UPDATE sessions SET active_seconds=active_seconds+max(0,?-node_start),node_start=NULL WHERE id=?',
                    (time.time(), sid),
                )

    def schedule(self, sid):
        with self.lock:
            if sid not in self.active and not self.closed:
                self.active.add(sid)
                self.pool.submit(self.worker, sid)

    def worker(self, sid):
        try:
            with self.db(True) as db:
                row = self.row(db, sid)
                if row['status'] not in ('queued', 'running'):
                    return
                state = json.loads(row['initial'])
                db.execute("UPDATE sessions SET status='running',error=NULL WHERE id=?", (sid,))
                self.emit(db, sid, 'session.started', {})
            cfg = {'configurable': {'thread_id': sid}, 'recursion_limit': state['limits']['steps'] + 8}
            with tracing_context(enabled=False):
                snapshot = self.graph.get_state(cfg)
                value = None if snapshot.values else state
                if snapshot.interrupts:
                    iid = snapshot.interrupts[0].id
                    with self.db() as db:
                        action = db.execute(
                            'SELECT command FROM actions WHERE sid=? AND interrupt=?', (sid, iid)
                        ).fetchone()
                    if action:
                        value = Command(resume={iid: json.loads(action[0])})
                if value is not None or (snapshot.next and not snapshot.interrupts):
                    for update in self.graph.stream(value, cfg, stream_mode='updates', durability='sync'):
                        with self.db(True) as db:
                            if self.row(db, sid)['status'] != 'running':
                                return
                            for node in update:
                                if node != '__interrupt__':
                                    self.emit(db, sid, 'graph.updated', {'node': node})
                snapshot = self.graph.get_state(cfg)
            with self.db(True) as db:
                if self.row(db, sid)['status'] != 'running':
                    return
                for msg in snapshot.values['messages']:
                    self.message(db, sid, msg)
                if snapshot.interrupts:
                    wait = snapshot.interrupts[0]
                    pending = dict(wait.value, interrupt_id=wait.id)
                    status = (
                        'waiting_evidence'
                        if 'supply_photo' in pending['actions']
                        else 'needs_review'
                        if 'reason' in pending
                        else 'waiting_human'
                    )
                    self.emit(db, sid, 'approval.required', pending)
                elif snapshot.next:
                    raise RuntimeError('Graph stopped without interrupt')
                else:
                    status, pending = 'completed', None
                    self.emit(db, sid, 'session.completed', {})
                db.execute(
                    'UPDATE sessions SET status=?,pending=? WHERE id=?', (status, json.dumps(pending), sid)
                )
        except Exception as exc:
            reason = (
                str(exc) if isinstance(exc, (ModelError, ContractError, Conflict)) else type(exc).__name__
            )
            with self.db(True) as db:
                if self.row(db, sid)['status'] != 'cancelled':
                    db.execute(
                        "UPDATE sessions SET status='failed',error=?,pending=NULL WHERE id=?", (reason, sid)
                    )
                    self.emit(db, sid, 'session.failed', {'reason': reason, 'category': getattr(exc, 'category', type(exc).__name__)})
        finally:
            with self.lock:
                self.active.discard(sid)
                if self.get_session(sid)['status'] == 'queued':
                    self.schedule(sid)

    @contextmanager
    def _registration(self):
        with self.lock, ExitStack() as locks:
            if self.closed:
                raise RuntimeClosed('运行时已关闭')
            with self.db(True) as db:
                yield locks, db

    def resume_session(self, sid, body):
        aid = body.get('action_id')
        if not isinstance(aid, str) or not 1 <= len(aid) <= 100:
            raise InvalidAction('需要 action_id')
        with self._registration() as (locks, db):
            row = self.row(db, sid)
            previous = db.execute('SELECT body FROM actions WHERE sid=? AND id=?', (sid, aid)).fetchone()
            if previous:
                if json.dumps(json.loads(previous[0]), sort_keys=True) != json.dumps(body, sort_keys=True):
                    raise Conflict('操作编号冲突', 'ACTION_ID_CONFLICT')
                return
            pending = json.loads(row['pending'] or 'null')
            if (
                not pending
                or row['status'] not in ('waiting_human', 'needs_review', 'waiting_evidence')
                or pending['interrupt_id'] != body.get('interrupt_id')
                or any(pending.get(k) != body.get(k) for k in ('expected_version', 'work_order_id'))
            ):
                raise Conflict('中断或工单版本已变化', 'STALE_ACTION_CONTEXT')
            if 'expected_version' in pending and type(body.get('expected_version')) is not int:
                raise InvalidAction('工单版本无效')
            action, note, refs = body.get('action'), body.get('note'), body.get('evidence_refs', [])
            if (
                action not in pending['actions']
                or not isinstance(note, str)
                or not note.strip()
                or len(note) > 2000
            ):
                raise InvalidAction('操作、说明或证据编号无效')
            if (not isinstance(refs, list) or any(not isinstance(r, str) for r in refs)
                    or len(set(refs)) != len(refs)):
                raise InvalidEvidence('操作、说明或证据编号无效')
            if bool(refs) != (action in ('feedback', 'supply_photo')):
                raise InvalidEvidence('补拍和处置反馈需要新的现场证据')
            state = json.loads(row['initial'])
            if self.settings.profile == 'production' and state['fixture']:
                raise Conflict('生产环境禁止授权演练工单', 'AUTHORIZATION_INVALID')
            if action in ('approve', 'accept') and (governed(state) or state.get('mission_binding')):
                state['messages'] = [json.loads(m[0]) for m in db.execute(
                    'SELECT body FROM messages WHERE sid=? ORDER BY rowid', (sid,))]
                order = json.loads(db.execute('SELECT body FROM orders WHERE sid=?', (sid,)).fetchone()[0])
                if governed(state) and not decision_valid(self, locks, state, order['plan']):
                    raise Conflict(STALE, 'AUTHORIZATION_INVALID')
                receipts = order['receipts'] if action == 'accept' else None
                if receipts and state.get('sensor_pin') and state.get('mission_binding'):
                    latest = db.execute("SELECT command FROM actions WHERE sid=? ORDER BY rowid DESC LIMIT 1",
                                        (sid,)).fetchone()
                    if not latest or json.loads(latest[0])['update'] != receipts[-1]:
                        raise Conflict('回执不是最新处置记录', 'STALE_ACTION_CONTEXT')
                if not current_plan(self.evidence, locks, state, order['plan'], receipts=receipts):
                    raise Conflict('当前依据已失效，请重新研判', 'AUTHORIZATION_INVALID')
            if action in ('approve', 'accept') and state.get('sensor_pin'):
                batch = self.sensors.resolve(state) if self.sensors else None
                if not batch:
                    raise Conflict('绑定的传感记录不可用，请恢复原批次或转人工复核', 'ASSESSMENT_BLOCKED')
                # Orders drafted by older versions could omit newer readings.
                records = {o['id']: o for (raw,) in db.execute('SELECT body FROM messages WHERE sid=?', (sid,))
                           for o in json.loads(raw)['payload'].get('observations', [])}
                if correlate(state['sensor_pin'], records.values(), (), batch=batch)['gaps']:
                    raise Conflict('传感核查尚未完成，请转人工复核', 'ASSESSMENT_BLOCKED')
            if refs:
                at = db.execute(
                    "SELECT at FROM events WHERE sid=? AND type='approval.required' ORDER BY seq DESC LIMIT 1",
                    (sid,),
                ).fetchone()[0]
                maximum = state['limits']['evidence_items']
                if state.get('sensor_pin'):
                    sensor_ids = {o['id'] for (raw,) in db.execute('SELECT body FROM messages WHERE sid=?', (sid,))
                                  for o in json.loads(raw)['payload'].get('observations', [])
                                  if o['source'] != 'photo'}
                    maximum -= len(sensor_ids) + int(action == 'supply_photo')
                self.evidence.attach(db, row['incident'], refs, after=at, maximum=maximum)
                for ref in refs:
                    self.emit(db, sid, 'evidence.created', {'id': ref, 'location': state['location']})
            if action == 'accept':
                order = json.loads(db.execute('SELECT body FROM orders WHERE sid=?', (sid,)).fetchone()[0])
                latest_feedback = order['receipts'][-1]
                if latest_feedback['action'] != 'feedback' or not latest_feedback['evidence_refs']:
                    raise Conflict('缺少有效回执', 'EVIDENCE_CONFLICT')
                linked = self.evidence.related_ids(row['incident'])
                for ref in latest_feedback['evidence_refs']:
                    if ref not in linked or self.evidence.read_image(ref) is None:
                        raise Conflict('回执证据无效', 'EVIDENCE_CONFLICT')
            command = dict(
                action_id=uuid4().hex,
                client_action_id=aid,
                action=action,
                note=note,
                update=dict(
                    order_id=pending.get('work_order_id'),
                    action=action,
                    actor='部署授权操作席',
                    at=utc_now(),
                    note=note,
                    evidence_refs=refs,
                    fixture=state['fixture'] or bool(self.models),
                ),
            )
            db.execute(
                'INSERT INTO actions VALUES(?,?,?,?,?)',
                (sid, aid, json.dumps(body), pending['interrupt_id'], json.dumps(command)),
            )
            self.emit(db, sid, 'approval.received', command)
            db.execute("UPDATE sessions SET status='queued',pending=NULL WHERE id=?", (sid,))
        self.schedule(sid)

    def control(self, sid, operation):
        with self.lock, self.db(True) as db:
            row = self.row(db, sid)
            if operation == 'cancel' and row['status'] not in ('completed', 'cancelled'):
                if db.execute(
                    "SELECT 1 FROM turns WHERE sid=? AND node='submit_lesson'", (sid,)
                ).fetchone():
                    raise Conflict('经验已登记，会话即将结束')
                report = db.execute('SELECT body FROM reports WHERE sid=?', (sid,)).fetchone()
                if report:
                    candidate = json.loads(report[0]).get('lesson_candidate')
                    try:
                        committed = self.rag().matching_lesson(candidate) if candidate else None
                    except ValueError:
                        committed = None
                    if committed:
                        raise Conflict('经验已登记，请重试以恢复会话')
                db.execute("UPDATE sessions SET status='cancelled',pending=NULL WHERE id=?", (sid,))
                self.close_attempts(db, sid, 'cancelled')
                self.emit(db, sid, 'session.cancelled', {})
                return
            if operation != 'retry' or row['status'] != 'failed':
                raise Conflict('会话状态不支持该操作')
            db.execute("UPDATE sessions SET status='queued' WHERE id=?", (sid,))
        self.schedule(sid)

    def close(self):
        with self.lock:
            if self.closed:
                return
            self.closed = True
        self._resources.close()
