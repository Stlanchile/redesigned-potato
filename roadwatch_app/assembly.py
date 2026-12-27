import sqlite3
import threading
from contextlib import ExitStack, contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path

from agent_runtime.overview import overview
from evidence_store import EvidenceStore
from roadwatch_config import auth, check_storage, load
from roadwatch_devices.service import Operations
from roadwatch_missions.linkage import recover_links
from roadwatch_missions.operations import journal, UNAVAILABLE_JOURNAL
from roadwatch_missions.service import Missions
from roadwatch_rag import IndexNotReady, RagError, RagStore
from roadwatch_telemetry.service import Telemetry
from roadwatch_work_orders.common import Problem
from roadwatch_work_orders.relations import Relations
from roadwatch_work_orders.service import Dispatch
from roadwatch_work_orders.store import Store
from roadwatch_work_orders.swarm import Swarm
from robot_gateway import RobotGateway

from .dashboard import Dashboard
from .probes import reader
from .readiness import ERRORS, Readiness, startup
from .transport import Handler


class RoadWatchServer(ThreadingHTTPServer):
    def __init__(self, address, robot_config, evidence_root=None, rag_store=None, settings=None, *,
                 simulate_devices=False, backend_next=False, allow_shared_closure=False):
        self.settings = settings or load(overrides={'server.host': address[0], 'server.port': address[1]})
        s = self.settings
        if s['security.mode'] == 'local_trusted' and address[0] not in ('localhost', '127.0.0.1'):
            raise ValueError('local_trusted requires loopback binding')
        if simulate_devices and (s.profile != 'development' or address[0] not in ('127.0.0.1', 'localhost')):
            raise ValueError('Device simulation requires loopback development')
        if allow_shared_closure and not backend_next:
            raise ValueError('Shared closure requires the local candidate')
        self.candidate = None
        if backend_next:
            from .candidate import validate_local
            validate_local(address, robot_config, s)
        self.devices = None
        self.dashboard = Dashboard()
        self.sessions = auth.Sessions(s)
        self.protect_writes = s['security.mode'] != 'token' or bool(s['security.operator_token'])
        # Real camera frames can be the source of a managed photograph. Keep the
        # unauthenticated demo server and synthetic stream usable on their own.
        self.protect_camera = robot_config.source != 'mock' and self.protect_writes
        check_storage(s, evidence_root)
        self.evidence = EvidenceStore(evidence_root or s['evidence.data_dir'])
        self.rag_store = rag_store
        self.rag_lock = threading.Lock()
        initial = startup(s)
        self.live_initial = initial
        self.live_error = ERRORS[initial]
        self.swarm = None
        super().__init__(address, Handler)
        try:
            if s['telemetry.enabled'] and s['telemetry.local_port'] == self.server_port:
                raise ValueError('Telemetry and RoadWatch must use different local ports')
            relations = Relations(self.evidence.database, self.dispatch_reader, self.evidence._read_original)
            self.dispatch_store = Store(self.evidence.root / 'dispatch.sqlite3', self.dispatch_reader)
            self.dispatch = Dispatch(Swarm(self.dispatch_source, self.dispatch_reader, overview, relations),
                                     self.submit_swarm, self.dispatch_store)
            if simulate_devices:
                self.devices = Operations(self.evidence.root / 'devices.sqlite3', self.evidence, assessment=self.assessment)
            self.robot = RobotGateway(robot_config)
            if not self.live_error:
                from agent_runtime.runtime import Runtime
                self.swarm = Runtime(s['storage.swarm_dir'], self.evidence, self.knowledge_store,
                                     settings=s, robot=self.robot, before_recovery=self.dispatch.initialize)
            else:
                self.dispatch.initialize()
            if simulate_devices:
                with journal(self.missions.operations, serialize=True) as ops:
                    if ops is UNAVAILABLE_JOURNAL:
                        raise RuntimeError('设备联动日志暂不可用')
                    recover_links(self.evidence, ops)
            self.readiness = Readiness(self, initial)
            self.telemetry = Telemetry(s, self.evidence)
            if backend_next:
                from .candidate import Candidate
                self.candidate = Candidate(self, allow_shared_closure)
            self.robot.start()
            self.telemetry.start()
            if self.candidate:
                self.candidate.start()
        except BaseException as error:
            try:
                self.server_close()
            except BaseException as cleanup_error:
                error.add_note(f'Server cleanup failed: {cleanup_error!r}')
            raise

    @staticmethod
    @contextmanager
    def dispatch_reader(path, deadline):
        with reader(path, deadline) as db:
            db.row_factory = sqlite3.Row
            yield db

    def dispatch_source(self):
        if self.swarm:
            return self.swarm.path, 'RUNTIME_CLOSED' if self.swarm.closed else None
        reason = self.live_initial if self.live_initial != 'OK' else 'RUNTIME_NOT_CREATED'
        return Path(self.settings['storage.swarm_dir']) / 'operations.sqlite3', reason

    def submit_swarm(self, sid, body, write):
        if not self.swarm or self.swarm.closed:
            raise Problem(503, '运行时不可用', 'SERVICE_UNAVAILABLE')
        from agent_runtime.submission import Rejected, submit
        try:
            return submit(self.swarm, sid, body, write)
        except Rejected as exc:
            raise Problem(exc.status, str(exc), exc.reason) from exc

    @contextmanager
    def assessment(self):
        from roadwatch_missions.assessment import assessment
        runtime = self.swarm
        with journal(runtime.path if runtime and runtime.sensors else None, serialize=True) as ops:
            yield lambda db, event: assessment(self.evidence, db, ops, event)

    @property
    def missions(self):
        runtime = self.swarm
        return Missions(self.evidence, runtime.settings if runtime else self.settings,
                        self.robot, runtime.path if runtime else None, knowledge=self.knowledge_store,
                        exercise_close=self.candidate.close_checks if self.candidate else None)

    def knowledge_store(self):
        with self.rag_lock:
            if self.rag_store is None:
                from roadwatch_rag.governance import inventory
                if inventory(self.settings['rag.db_path'])['version'] != 2:
                    raise IndexNotReady('Initialize the knowledge database with the RAG CLI')
                try:
                    self.rag_store = RagStore.from_env(self.settings)
                except ValueError as exc:
                    raise RagError('Invalid RAG environment settings') from exc
            return self.rag_store

    def server_close(self):
        with ExitStack() as resources:
            resources.callback(super().server_close)
            if hasattr(self, 'dispatch_store'):
                resources.callback(self.dispatch_store.close)
            if self.devices is not None:
                resources.callback(self.devices.close)
            if hasattr(self, 'robot'):
                resources.callback(self.robot.close)
            if self.swarm is not None:
                resources.callback(self.swarm.close)
            if hasattr(self, 'readiness'):
                resources.callback(self.readiness.close)
            if hasattr(self, 'telemetry'):
                resources.callback(self.telemetry.close)
            if self.candidate:
                resources.callback(self.candidate.close)
