"""Application boundary for the local exercise. No second listener or polling client."""

import sqlite3
from contextlib import contextmanager
from threading import Event, RLock, Thread
from time import monotonic
from urllib.parse import urlsplit

from agent_runtime.rehearsal import Consultations
from roadwatch_devices import procedures
from roadwatch_missions import checks, detections, judgment, media, schedule
from roadwatch_missions.exercise import scope
from roadwatch_rag import RagStore, materials
from roadwatch_records import (
    Refusal,
    current,
    digest,
    ensure,
    fields,
    found,
    initialize,
    latest,
    listing,
    page,
    receipt,
    replay,
    require,
    split,
    token,
)
from roadwatch_spatial.exercise import directory
from roadwatch_telemetry import onboard
from roadwatch_telemetry.snapshot import utc
from roadwatch_time import utc_now
from roadwatch_work_orders import field
from roadwatch_work_orders.service import local_orders

from .casework import Casework
from .exercise_overview import summary


def validate_local(address, robot, settings):
    if (
        address[0] not in ('127.0.0.1', 'localhost')
        or settings.profile != 'development'
        or settings['security.mode'] != 'session'
        or settings['privacy.allow_external_evidence_upload']
        or settings['privacy.allow_external_embedding_upload']
        or settings['swarm.enabled']
        or robot.enabled
        and (robot.source != 'mock' or urlsplit(robot.base_url).hostname != '127.0.0.1')
        or settings['telemetry.enabled']
        and (
            settings['telemetry.origin'] != 'synthetic'
            or settings['telemetry.provider'] != 'tunnel'
            or settings['telemetry.purpose'] != 'exercise'
            or settings['telemetry.mission_id']
            or settings['telemetry.target_id']
        )
    ):
        raise ValueError('The candidate requires isolated session-authenticated loopback exercises')


DEVICES = procedures.ROUTES
GRAPH = ('workflows', 'runs')
OFFICE = ('repairs', 'verifications')
KNOWLEDGE = ('materials', 'citations')


class Candidate:
    routes = {
        'GET': (
            'overview',
            'capabilities',
            'catalog',
            'receipts',
            'plans',
            'dispatches',
            'files',
            'files/content',
            'timeline',
            'bindings',
            'alarms',
            'gas.csv',
            'checks',
            'reports',
            'reports/export',
            'detections',
            'assessments',
            'evaluate',
            *OFFICE,
            *KNOWLEDGE,
            'answers',
            *GRAPH,
            'runs/stream',
            *DEVICES,
        ),
        'POST': (
            'plans',
            'schedule',
            'dispatches',
            'files',
            'bindings',
            'checks',
            'reports',
            'detections',
            'assessments',
            'evaluate',
            *OFFICE,
            *KNOWLEDGE,
            *GRAPH,
            *DEVICES,
        ),
    }

    def close_checks(self, db, mission):
        checks.close_checks(db, mission, self.evidence, self.alarms(mission['mission_id']))

    def __init__(self, server, closure):
        self.server = server
        self.closure = closure
        self.evidence, self.telemetry = server.evidence, server.telemetry
        self.office = server.dispatch_store
        self.devices = server.devices
        if self.devices:
            procedures.setup(self.devices)
        self.casework = Casework(server, closure)
        self.knowledge = None
        self.lock, self.stop = RLock(), Event()
        self.graph = Consultations(
            server.settings['storage.swarm_dir'],
            lambda refs, allowed: self.casework.projection(refs, allowed, self.rag),
            self.stop,
        )
        self.worker = Thread(target=self._poll, name='exercise-schedule', daemon=True)
        self.scheduler_error = False
        with self.evidence._db(write=True) as db:
            initialize(db)
            schedule.initialize(db)
            media.initialize(db)
            db.execute("""CREATE TABLE IF NOT EXISTS next_missing (
                mission_id TEXT, code TEXT, follow_up_id TEXT, PRIMARY KEY(mission_id,code))""")
            db.execute("""CREATE TABLE IF NOT EXISTS next_intents (
                action_id TEXT PRIMARY KEY, destination TEXT NOT NULL, fingerprint TEXT NOT NULL, at TEXT NOT NULL)""")
        with self.office.write() as db:
            initialize(db)
        if self.telemetry.enabled:
            self.telemetry.store.observer = onboard.Observer(self.telemetry.store, self.mission_end)

    def rag(self):
        with self.lock:
            if self.knowledge is None:
                from pathlib import Path

                path = Path(self.server.settings['rag.db_path'])
                if not path.exists():
                    with self.server.rag_lock:
                        if self.server.rag_store is None:
                            self.server.rag_store = RagStore.from_env(self.server.settings)
                store = self.server.knowledge_store()
                with store._db(write=True) as db:
                    initialize(db)
                self.knowledge = store
            return self.knowledge

    def mission_end(self, mid):
        with self.evidence._db() as db:
            row = db.execute(
                "SELECT ended_at FROM missions_v1 WHERE mission_id=? AND mode='exercise'", (mid,)
            ).fetchone()
            if not row:
                raise ValueError('Missing bound exercise')
            return row[0]

    def start(self):
        self.reconcile()
        self.worker.start()

    def close(self):
        self.stop.set()
        if self.worker.ident:
            self.worker.join()

    def _poll(self):
        while not self.stop.wait(1):
            try:
                with self.lock, self.evidence._db(write=True) as db:
                    now = utc_now()
                    schedule.schedule(db, now)
                    schedule.expire(db, now)
                with self.lock:
                    procedures.sweep(self.devices)
                self.scheduler_error = False
            except (sqlite3.Error, OSError, ValueError, Refusal):
                self.scheduler_error = True

    @contextmanager
    def sensors(self, *, write=False):
        store = self.telemetry.store
        if store.assignment is None:
            if write:
                raise Refusal(503, 'SERVICE_UNAVAILABLE', '请核对采集服务、登记与写入锁')
            if store.path.is_file():
                with self.server.dispatch_reader(store.path, monotonic() + 2) as db:
                    if db.execute("SELECT 1 FROM sqlite_master WHERE name='next_bindings'").fetchone():
                        yield db
                        return
            yield None
            return
        with store.transaction(write=write) as db:
            yield db

    def alarms(self, mid, source_id=None, point=None):
        with self.sensors() as db:
            if db is None:
                return dict(events=[], buzzers=[], confirmed_count=0, pending_review=0, alert_ids=[])
            return onboard.summaries(db, mid, source_id, point)

    def orders(self, mid):
        remote, *_ = self.server.dispatch.swarm.read()
        with self.office.read() as db:
            local = local_orders(db, {'mission_id': mid})[0]
        return [r for r in remote if r['mission_id'] == mid and r['fixture']] + local

    def read(self, name, query):
        if name == 'overview':
            return summary(self, query)
        if name in DEVICES:
            return procedures.read(self.devices, name, query)
        if name in GRAPH:
            return self.graph.read(name, query)
        if name in OFFICE:
            if 'event_id' in query:
                from roadwatch_missions.store import binding

                with self.evidence._db() as db:
                    scope(db, found(binding(db, token(query['event_id'])))['mission_id'])
            return field.read(self.office, name, query, self.server.dispatch)
        if name == 'materials':
            return materials.read(self.rag(), query)
        if name == 'answers':
            return materials.answers(self.rag(), query)
        if name == 'citations':
            with self.rag()._db() as db:
                return listing(db, name, query, 'business_id mission_id target_type')
        if name == 'capabilities':
            fields(query)
            return dict(
                mode='exercise',
                shared_seat=True,
                shared_closure=self.closure,
                real_control=False,
                device_simulation=self.devices is not None,
                local_consultations=True,
                live=self.server.swarm is not None,
                model_inference=False,
                scheduler_healthy=not self.scheduler_error,
                telemetry=self.telemetry.latest()['source'],
            )
        if name == 'catalog':
            fields(query, '', 'tunnel_id terminal_id target_id bore direction map_version')
            return directory(query)
        if name == 'receipts':
            fields(query, 'action_id')
            with self.lock:
                self.reconcile(token(query['action_id']))
                with self.evidence._db() as db:
                    aid = token(query['action_id'])
                    if db.execute('SELECT 1 FROM next_intents WHERE action_id=?', (aid,)).fetchone():
                        raise Refusal(503, 'WRITE_RESULT_UNKNOWN', '请先恢复原业务库再核对回执')
                    return found(replay(db, aid))
        if name == 'bindings':
            with self.sensors() as db:
                if db is None:
                    fields(query, '', 'id version mission_id target_id source_id status offset limit')
                    if 'id' in query:
                        raise Refusal(404, 'NOT_FOUND', '未找到绑定')
                    require('version' not in query)
                    return page([], query)
                return listing(db, name, query, 'mission_id target_id source_id status')
        with self.evidence._db() as db:
            db.execute('BEGIN')
            mid = query.get('mission_id')
            if mid:
                scope(db, mid)
            if name == 'detections':
                if 'meter_id' in query:
                    fields(query, 'meter_id target_id')
                    return detections.meter_history(db, token(query['meter_id']), token(query['target_id']))
                return listing(db, name, query, 'mission_id target_id status batch_id stage input_id')
            if name in ('assessments', 'evaluate'):
                return listing(db, 'evaluations' if name == 'evaluate' else name, query)
            if name == 'plans':
                return schedule.plans(db, query)
            if name == 'dispatches':
                return dict(listing(db, name, query), terminal=current(db, 'terminals', schedule.TERMINAL))
            if name == 'files/content':
                fields(query, 'id', 'mission_id')
                item, raw = media.content(db, query['id'], mid)
                return raw, item['mime']
            if name == 'files' or name == 'timeline':
                with self.sensors() as tx:
                    samples = list(onboard.index(tx, mid)) if tx else []
                return media.index(db, query, samples)
            if name == 'gas.csv':
                fields(query, 'mission_id source_id')
                with self.sensors() as tx:
                    files = latest(db, 'files', mid)
                    return onboard.gas_csv(tx, mid, token(query['source_id']), files), 'text/csv; charset=utf-8'
            if name == 'alarms':
                fields(query, 'mission_id', 'source_id target_id frames limit offset')
                result = self.alarms(mid, query.get('source_id'), query.get('target_id'))
                result['link'] = self.telemetry.latest()['link']
                require(query.get('frames', 'false') in ('true', 'false'))
                if query.get('frames') == 'true':
                    with self.sensors() as tx:
                        frames = (
                            list(onboard.frames(tx, mid, query.get('source_id'), query.get('target_id')))
                            if tx
                            else []
                        )
                        result['frames'] = page(list(reversed(frames)), query)
                return result
            if name == 'checks':
                fields(query, 'mission_id')
                alarms = self.alarms(mid)
                result = checks.progress(db, mid, self.evidence, alarms, recommend=True)
                result['recommended_events'] = alarms
                result['follow_ups'] = dict(
                    db.execute('SELECT code,follow_up_id FROM next_missing WHERE mission_id=?', (mid,))
                )
                return result
            if name == 'reports':
                result = listing(db, name, query)
                if 'id' in result:
                    result['current_orders'] = self.orders(result['mission_id'])
                return result
            if name == 'reports/export':
                fields(query, 'id')
                item = found(current(db, 'reports', token(query['id'])))
                ensure(item['status'] == 'archived' and digest(item['snapshot']) == item['sha256'])
                return item
        raise Refusal(404, 'NOT_FOUND')

    def destination(self, name):
        if name in DEVICES:
            return procedures.transaction(self.devices)
        if name in GRAPH:
            return self.graph.db(write=True)
        if name in KNOWLEDGE:
            return self.rag()._db(write=True)
        if name == 'bindings':
            return self.sensors(write=True)
        return self.office.write()

    def reconcile(self, action_id=None):
        # Only receipts are reconciled. Never redispatch an unknown operation.
        with self.evidence._db() as db:
            pending = db.execute(
                'SELECT * FROM next_intents WHERE ? IS NULL OR action_id=?', (action_id, action_id)
            ).fetchall()
        for item in pending:
            name, aid, fp = item['destination'], item['action_id'], item['fingerprint']
            if name in DEVICES and not self.devices:
                continue
            if name == 'bindings' and self.telemetry.store.assignment is None:
                continue
            with self.destination(name) as tx:
                result = replay(tx, aid, fp)
            if result:
                self.finish(aid, fp, result)
            else:
                # Every target commits the operation and its receipt together.
                # With one writer, absence proves that no target write committed.
                with self.evidence._db(write=True) as db:
                    db.execute('DELETE FROM next_intents WHERE action_id=?', (aid,))

    def finish(self, aid, fp, result):
        with self.evidence._db(write=True) as db:
            receipt(db, aid, fp, result)
            db.execute('DELETE FROM next_intents WHERE action_id=?', (aid,))
        return result

    def write(self, name, data):
        aid, expected, body = split(data)
        fp = digest([name, data])
        with self.lock:
            self.reconcile(aid)
            with self.evidence._db(write=True) as db:
                if result := replay(db, aid, fp):
                    return result
                intent = db.execute('SELECT * FROM next_intents WHERE action_id=?', (aid,)).fetchone()
                ensure(not intent or intent['fingerprint'] == fp, '操作编号已用于其他请求', 'ACTION_ID_CONFLICT')
                if name not in ('bindings', *OFFICE, *KNOWLEDGE, *GRAPH, *DEVICES):
                    result = self.mutate(db, name, body, aid, expected)
                    return receipt(db, aid, fp, result)
                db.execute('INSERT OR IGNORE INTO next_intents VALUES(?,?,?,?)', (aid, name, fp, utc_now()))
            if name in DEVICES:
                if name == 'drills' and body.get('action') == 'dispatch':
                    result = procedures.dispatch(self.devices, body, aid, expected, fp)
                else:
                    context = None
                    if name == 'manual-devices':
                        with self.evidence._db() as db:
                            scope(db, body.get('mission_id'), active=not expected)
                    elif name == 'drills' and body.get('action') == 'start':
                        context = procedures.context(self.devices, self.evidence, body.get('incident_id'))
                    with self.destination(name) as tx:
                        result = replay(tx, aid, fp)
                        if not result:
                            value = procedures.mutate(self.devices, tx, name, body, aid, expected, context)
                            result = receipt(tx, aid, fp, value)
                return self.finish(aid, fp, result)
            if name in GRAPH:
                with self.destination(name) as tx:
                    result = replay(tx, aid, fp)
                    if not result:
                        value = self.graph.mutate(tx, name, body, aid, expected)
                        result = receipt(tx, aid, fp, value)
                return self.finish(aid, fp, result)
            if name in (*OFFICE, *KNOWLEDGE):
                operation = self.casework.prepare(
                    name, body, aid, expected, self.rag() if name in KNOWLEDGE else None
                )
                with self.destination(name) as tx:
                    result = replay(tx, aid, fp) or receipt(tx, aid, fp, operation(tx))
                return self.finish(aid, fp, result)
            # Use evidence before telemetry, matching the existing review lock order.
            with self.evidence._db(write=True) as db:
                if body.get('action') == 'bind':
                    scope(db, body.get('mission_id'), token(body.get('target_id')), active=True)
                with self.destination(name) as tx:
                    result = replay(tx, aid, fp)
                    if not result:
                        store = self.telemetry.store
                        result = onboard.bind(
                            tx, store.source, store.scope, body, aid, expected, utc(self.telemetry.clock())
                        )
                        result = receipt(tx, aid, fp, result)
            return self.finish(aid, fp, result)

    def mutate(self, db, name, data, aid, expected):
        mid = data.get('mission_id')
        if name == 'detections':
            return detections.mutate(db, self.evidence, data, aid, expected)
        if name == 'evaluate':
            return detections.evaluate(db, data, aid, expected)
        if name == 'assessments':
            return judgment.mutate(db, self.server.missions, data, aid, expected, self.alarms)
        if name == 'plans':
            return schedule.change(db, data, aid, expected, utc_now())
        if name == 'schedule':
            return schedule.trigger(db, data, expected, utc_now())
        if name == 'dispatches':
            return schedule.dispatch(db, data, aid, expected, utc_now())
        if name == 'files':
            return media.upload(db, self.evidence, data, aid, expected)
        if name == 'checks':
            return checks.record(db, self.evidence, data, aid, expected, self.alarms(mid))
        if name == 'reports':
            return checks.report(
                db, data, aid, expected, self.orders(mid) if mid else [], self.evidence, self.alarms
            )
        raise Refusal(404, 'NOT_FOUND')
