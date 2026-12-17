import json
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from http_support import running, request
from roadwatch_config import load
from roadwatch_rag import RagStore
from robot_gateway import RobotConfig
from server import RoadWatchServer
from test_roadwatch_rag import FixtureEmbedder


class Readiness(unittest.TestCase):
    def listener(self, seed=True, **options):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        endpoint = 'http://127.0.0.1:1'
        settings = load(root, {}, {
            'security.mode': 'token', 'security.operator_token': 'sentinel-token-for-test-only',
            'model.base_url': endpoint, 'model.trusted_base_url': endpoint,
            'model.analysis_model': 'fixture', 'model.summarize_model': 'fixture',
            'swarm.enabled': True, **options})
        if seed:
            RagStore(settings['rag.db_path'], FixtureEmbedder())
        self.headers = {'Authorization': 'Bearer sentinel-token-for-test-only'}
        self.app = self.enterContext(running(RoadWatchServer(
            ('127.0.0.1', 0), RobotConfig(), settings=settings)))
        return self.app

    def get(self, path='runtime/status', expected=200, headers=None):
        code, meta, data = request(self.app, 'GET', '/api/' + path,
                                   self.headers if headers is None else headers)
        self.assertEqual(code, expected, data)
        self.assertEqual(meta['Cache-Control'], 'no-store')
        self.assertNotIn(b'sentinel', data)
        return json.loads(data)

    def reason(self, expected):
        report = self.get()
        self.assertEqual(report['readiness']['reason_code'], expected)
        self.assertEqual(self.get('ready', 200 if expected == 'OK' else 503), report['readiness'])
        self.assertTrue(expected == 'OK' or report['next_steps'])
        return report['components']

    def test_disabled(self):
        self.listener(False, **{'swarm.enabled': False})
        self.assertEqual(self.get('health', headers={}), {'status': 'ok'})
        self.reason('LIVE_DISABLED')
        self.assertTrue(self.get('runtime/capabilities')['swarm']['replay_enabled'])

    def test_configuration(self):
        self.listener(False, **{'model.analysis_model': ''})
        self.reason('MODEL_CONFIG_INVALID')
        self.listener(False)
        self.reason('KNOWLEDGE_UNINITIALIZED')
        with patch('roadwatch_app.readiness.import_module', side_effect=ImportError):
            self.listener()
            self.reason('DEPENDENCY_MISSING')
        app = self.listener(**{'model.trusted_base_url': ''})
        self.reason('MODEL_POLICY_DENIED')
        app.swarm.close()
        self.reason('RUNTIME_CLOSED')

    def test_storage(self):
        app = self.listener()
        components = self.reason('OK')
        self.assertEqual(components['model']['reason_code'], 'NO_RECENT_RESULT')
        self.assertEqual(components['knowledge']['reason_code'], 'NO_REVISIONS')
        self.assertEqual(components['storage']['reason_code'], 'EVIDENCE_UNINITIALIZED')
        self.assertFalse(app.evidence.database.exists())
        app.evidence._initialize()
        self.assertEqual(self.reason('OK')['storage']['state'], 'ok')
        for path in (app.swarm.path, app.swarm.path.with_name('checkpoints.sqlite3'),
                     app.evidence.database, Path(app.settings['rag.db_path'])):
            saved = path.rename(path.with_suffix('.saved'))
            self.reason('STORAGE_UNAVAILABLE')
            self.assertFalse(path.exists())
            saved.rename(path)
            self.reason('OK')
        with sqlite3.connect(app.swarm.path) as db:
            db.execute('BEGIN EXCLUSIVE')
            self.reason('CHECK_TIMEOUT')
            # SQLite tracks locks inside this process too. A second process
            # detects whether a probe inadvertently released the OS lock.
            subprocess.run([sys.executable, '-c', """
import sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=0)
try:
    db.execute('BEGIN IMMEDIATE')
except sqlite3.OperationalError as error:
    if error.sqlite_errorcode != sqlite3.SQLITE_BUSY:
        raise
else:
    raise AssertionError('exclusive lock lost during probe')
finally:
    db.close()
""", str(app.swarm.path)], check=True, timeout=5)
        self.reason('OK')
        app.evidence.database.write_bytes(b'corrupt')
        self.reason('STORAGE_UNAVAILABLE')

    def test_wal_and_schema(self):
        app = self.listener()
        path = app.swarm.path.with_name('checkpoints.sqlite3')
        conn = app.swarm.conn
        self.assertEqual(conn.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
        conn.execute('CREATE TABLE checkpoints(id)')
        conn.execute('CREATE TABLE writes(id)')
        conn.execute('INSERT INTO writes VALUES(1)')
        conn.commit()
        before = set(path.parent.iterdir())
        self.reason('OK')
        self.assertEqual(set(path.parent.iterdir()), before)
        conn.execute('DROP TABLE writes')
        self.reason('STORAGE_UNAVAILABLE')
        conn.execute('CREATE TABLE writes(id)')
        self.reason('OK')
        with sqlite3.connect(app.settings['rag.db_path']) as db:
            db.execute('DROP TABLE knowledge_fts')
        self.reason('KNOWLEDGE_UNINITIALIZED')

    def test_auth(self):
        self.listener()
        log = StringIO()
        with redirect_stderr(log):
            self.get('health?sentinel', 400)
            for path in ('ready', 'runtime/status'):
                self.get(path + '?sentinel', 403, {})
                self.get(path + '?sentinel', 400)
                self.get(path, 403, {'Authorization': 'Bearer bad'})
                self.get(path, 403, dict(self.headers, Origin='http://invalid'))
        self.assertNotIn('sentinel', log.getvalue())
        app = self.listener(**{'security.mode': 'local_trusted', 'security.operator_token': ''})
        origin = f'http://127.0.0.1:{app.server_port}'
        self.get('ready', headers={'Referer': origin + '/'})
        self.get('ready', headers={'Origin': origin})
        for extra in ({'Via': 'proxy'}, {'Host': 'localhost:1'}, {'Origin': 'http://invalid'}):
            self.get('ready', 403, {'Origin': origin, **extra})
        with patch.object(app, 'server_address', ('192.0.2.1', app.server_port)):
            self.get('ready', 403, {'Origin': origin})
        self.listener(**{'security.operator_token': '', 'swarm.enabled': False})
        self.get('ready', 403)

    def test_shared_timeout_and_recovery(self):
        probe = self.listener().readiness
        entered, release = threading.Event(), threading.Event()

        def slow(deadline):
            entered.set()
            release.wait(3)
            return 'LOCAL_READ_OK', 'SCHEMA_READABLE'

        with patch.object(probe.storage, 'check', side_effect=slow) as check, ThreadPoolExecutor(5) as pool:
            try:
                pending = [pool.submit(self.get, 'ready', 503) for _ in range(5)]
                self.assertTrue(entered.wait(1))
                self.get('health')
                for task in pending:
                    self.assertEqual(task.result()['reason_code'], 'CHECK_TIMEOUT')
                check.assert_called_once()
            finally:
                release.set()
                probe.pending.result(1)
        self.reason('OK')
        with patch.object(probe.storage, 'check', side_effect=RuntimeError('sentinel')):
            self.assertEqual(self.get('ready', 503)['reason_code'], 'CHECK_FAILED')
            self.assertEqual(self.get('runtime/status', 503)['code'], 'CHECK_FAILED')
        self.reason('OK')

    def test_session_isolation_and_expiry(self):
        options = {'security.mode': 'session', 'security.session_secret': 's' * 32,
                   'security.login_password': 'test-password-only', 'security.secure_cookie': False}
        first = self.listener(**options)
        cookie = {'Cookie': 'rw_session=' + first.sessions.issue()}
        self.get('ready', headers=cookie)
        self.listener(**options)
        self.get('ready', 403, cookie)
        self.app = first
        first.sessions.entries.clear()
        self.get('ready', 403, cookie)

    def test_no_external_probes(self):
        app = self.listener()
        root = Path(app.settings['storage.swarm_dir']).parent
        before = set(root.rglob('*'))
        with patch('urllib.request.OpenerDirector.open') as network, patch.object(app.robot, 'capture') as capture, \
                patch.object(app.swarm, 'model') as model, patch.object(app, 'knowledge_store') as rag:
            self.reason('OK')
            for spy in (network, capture, model, rag):
                spy.assert_not_called()
        self.assertEqual(before, set(root.rglob('*')))
        with patch.object(app, 'swarm', None):
            self.reason('RUNTIME_NOT_CREATED')


class DeviceBoundary(unittest.TestCase):
    def test_overdue_operation_is_untouched(self):
        import test_incident_closed_loop as joint
        fixture = joint.Joint('test_agreement')
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        fixture.report()
        fixture.start(False)
        operation = fixture.execute(device_id='sim-timeout')
        self.assertEqual(fixture.api('device-operations/' + operation['operation_id'])['state'], 'acknowledged')
        app = fixture.app
        app.devices.clock = lambda: operation['command']['deadline']

        def snapshot():
            paths = (app.devices.path, app.evidence.database, app.swarm.path, app.settings['rag.db_path'])
            return {path: Path(path).read_bytes() for path in paths}

        before = snapshot()
        with patch.object(app.swarm, 'model') as model, patch.object(app.robot, 'capture') as capture, \
                ThreadPoolExecutor(5) as pool:
            for result in pool.map(fixture.api, ['health', 'ready', 'runtime/status'] * 10):
                self.assertTrue(result)
            model.assert_not_called()
            capture.assert_not_called()
        self.assertEqual(snapshot(), before)
        self.assertEqual(fixture.counts(), (1, 1))
        self.assertEqual(fixture.api('device-operations/' + operation['operation_id'])['state'], 'timed_out')
