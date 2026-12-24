"""Real HTTP checks for the optional dashboard. No Node installation required."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import venv

from http_support import request, running
from roadwatch_app import static
from roadwatch_config import load
from robot_gateway import RobotConfig
from server import RoadWatchServer
from sdk_launcher import ports, released

ROOT = Path(__file__).resolve().parents[1]
MODE = 'server.dashboard_mode'
ENV = 'ROADWATCH_SERVER_DASHBOARD_MODE'


class DashboardHosting(unittest.TestCase):
    def server(self, mode):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        settings = load(folder, {}, {MODE: mode})
        return self.enterContext(running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), settings=settings)))

    def missing(self, server, path):
        status, headers, body = request(server, 'GET', path)
        self.assertEqual(status, 404, path)
        self.assertEqual(headers.get_content_type(), 'application/json')
        self.assertEqual(headers['X-RoadWatch-Error-Code'], 'NOT_FOUND')
        self.assertEqual(headers['X-RoadWatch-Recovery'], 'NONE')
        self.assertIn('error', json.loads(body))
        self.assertNotIn('Location', headers)

    def test_config_layers_and_validation(self):
        self.assertEqual(load(environ={})[MODE], 'bundled')
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.assertEqual(load(root, {})[MODE], 'bundled')
        (root / 'config').mkdir()
        profile = root / 'config/development.toml'
        profile.write_text('[server]\ndashboard_mode = "external"')
        self.assertEqual(load(root, {})[MODE], 'external')
        (root / '.env').write_text(ENV + '=bundled')
        self.assertEqual(load(root, {})[MODE], 'bundled')
        self.assertEqual(load(root, {ENV: 'external'})[MODE], 'external')
        self.assertEqual(load(root, {ENV: 'external'}, {MODE: 'bundled'})[MODE], 'bundled')
        for bad in ('', 'external ', 'EXTERNAL', 'private-value', True, 1):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, r'^Invalid server\.dashboard_mode$'):
                load(root, {ENV: bad})

    def test_concurrent_listeners_and_explicit_assets(self):
        bundled, external = self.server('bundled'), self.server('external')
        self.assertEqual(bundled.settings.capabilities(), external.settings.capabilities())
        with self.assertRaises(TypeError):
            external.settings.values[MODE] = 'bundled'
        for path in ('/api/health', '/api/runtime/capabilities', '/api/charts', '/api/events'):
            self.assertEqual(request(external, 'GET', path)[2], request(bundled, 'GET', path)[2])
        for path, file in static.DASHBOARD.items():
            with self.subTest(path=path):
                self.missing(external, path)
                status, _, body = request(bundled, 'GET', path)
                self.assertEqual(status, 200)
                self.assertEqual(body, file.read_bytes())
        for path in ('/index.html?mission=123', '/assets/dispatch-studio.js?v=1', '/assets/mission-player.css',
                     '/assets/demo-evidence/patrol-jk-cargo.jpg', '/assets/demo-evidence/crack-after.jpg',
                     '/assets/demo-evidence/jikeng-views.png', '/assets/../index.html', '/%69ndex.html',
                     '/swarm-assets/../assets/swarm.js', '/assets/', '/server.py', '/config/defaults.toml'):
            self.missing(external, path)
        self.assertEqual(request(bundled, 'GET', '/index.html')[2], (ROOT / 'index.html').read_bytes())

    def test_classic_fallback_shared_resources_and_missing_files(self):
        server = self.server('external')
        empty = Path(self.enterContext(tempfile.TemporaryDirectory()))
        shared = ['swarm.js', 'swarm.css', 'swarm-replay.js', 'robot-camera.js', 'robot-camera.css',
                  'inspection-evidence.js', 'inspection-evidence.css', 'demo-evidence/cabinet-before.jpg',
                  'demo-evidence/cabinet-after.jpg', 'demo-evidence/patrol-jk-launch.jpg']
        expected = {'/assets/' + name: ROOT / 'assets' / name for name in shared}
        expected['/assets/demo-evidence/spatial-grate.jpg'] = ROOT / 'roadwatch_evaluation/fixtures/grate.jpg'
        with patch.object(static, 'SWARM_DIST', empty):
            for path, file in {**expected, '/swarm.html?mode=replay': ROOT / 'swarm.html'}.items():
                status, headers, body = request(server, 'GET', path)
                self.assertEqual(status, 200, path)
                self.assertEqual(headers['Content-Type'], static.MIME[file.suffix])
                self.assertEqual(body, file.read_bytes())
            self.missing(server, '/swarm-assets/absent.js')
            (empty / 'swarm-assets').mkdir()
            (empty / 'swarm-assets/linked.js').symlink_to(ROOT / 'server.py')
            self.missing(server, '/swarm-assets/linked.js')
            with patch.object(static, 'ROOT', empty):
                self.missing(server, '/swarm.html')
        with patch.dict(static.SHARED, {'/assets/swarm.js': empty / 'absent.js'}):
            self.missing(server, '/assets/swarm.js')
        with patch.dict(static.DASHBOARD, {'/': empty / 'absent.html'}):
            self.missing(self.server('bundled'), '/')


class ExternalLauncher(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for package in ('roadwatch_work_orders', 'roadwatch_app', 'roadwatch_config', 'roadwatch_missions', 'roadwatch_spatial',
                        'roadwatch_devices', 'roadwatch_rag', 'roadwatch_sensors', 'roadwatch_telemetry',
                        'agent_runtime', 'incident_agents'):
            shutil.copytree(ROOT / package, self.root / package, ignore=shutil.ignore_patterns('__pycache__'))
        for name in ('scripts/isolated_dev.py', 'scripts/telemetry_fixture.py', 'scripts/telemetry_snapshot.json',
                     'contracts/coverage.json', 'config/defaults.toml',
                     'config/development.toml', 'server.py', 'robot_gateway.py', 'evidence_store.py',
                     'evidence_schema.sql', 'roadwatch_time.py', 'swarm.html'):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        for file in static.SHARED.values():
            destination = self.root / file.relative_to(ROOT)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, destination)
        (self.root / 'assets/demo-evidence/unregistered.jpg').write_bytes(b'private')
        self.port, = ports(1)
        self.backend = SimpleNamespace(server_port=self.port)
        self.origin = f'http://127.0.0.1:{self.port}'
        self.state = self.root / 'data/development'
        self.env = {'PATH': os.environ['PATH'], ENV: 'invalid-host-value', 'ROADWATCH_SWARM_ENABLED': 'true'}

    def command(self, *args):
        return [sys.executable, '-m', 'scripts.isolated_dev', 'backend', '--port', str(self.port),
                '--auth', 'session', *args]

    @contextmanager
    def launch(self, *args):
        log = self.root / 'summary'
        with log.open('w') as output:
            child = subprocess.Popen(self.command(*args), cwd=self.root, env=self.env, stdout=output,
                                     stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 20
                while 'Ctrl+C' not in log.read_text():
                    self.assertIsNone(child.poll(), 'isolated backend exited before readiness')
                    self.assertLess(time.monotonic(), deadline, 'backend startup timeout')
                    time.sleep(0.025)
                summary = log.read_text()
                self.assertIn('HTTP 可达', summary)
                self.assertIn(self.origin + '/api/health', summary)
                for secret in (self.state / 'session').read_text().splitlines():
                    self.assertFalse(secret in summary)
                yield summary
            finally:
                if child.poll() is None:
                    child.send_signal(signal.SIGINT)
                    self.assertEqual(child.wait(timeout=12), 130)
        released(self.port)

    def login(self):
        password = (self.state / 'session').read_text().splitlines()[1]
        status, headers, _ = request(self.backend, 'POST', '/auth/login?next=missions',
                                     {'Origin': self.origin}, 'password=' + password)
        self.assertEqual(status, 303)
        self.assertEqual(headers['Location'], '/index.html#tunnel')
        return {'Cookie': headers['Set-Cookie'].split(';')[0], 'Origin': self.origin}

    def test_missing_dependencies_port_conflict_and_bad_options(self):
        invalid = subprocess.run([sys.executable, 'server.py', '--port', '0'], cwd=self.root, env=self.env,
                                 timeout=10, capture_output=True, text=True)
        self.assertEqual(invalid.returncode, 2)
        self.assertIn('Invalid server.dashboard_mode', invalid.stderr)
        self.assertNotIn(self.env[ENV], invalid.stderr)

        def rejected(hint, mode='external'):
            result = subprocess.run(self.command('--dashboard-mode', mode), cwd=self.root, env=self.env,
                                    timeout=10, capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertIn(hint, result.stderr)
            self.assertNotIn('PRIVATE_MARKER', result.stderr + result.stdout)
            self.assertNotIn('HTTP 可达', result.stdout)

        rejected('.venv')
        rejected('参数错误', 'PRIVATE_MARKER')
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', self.port))
            listener.listen()
            rejected('已占用')

    def test_telemetry_only_launcher_excludes_host_registration_and_cleans_both_providers(self):
        venv.EnvBuilder(symlinks=True).create(self.root / '.venv')
        with (self.root / 'config/development.toml').open('a') as config:
            config.write('\n[telemetry]\nsource_id = "other"\ngeneration = "private"\nrobot_id = "other"\n')
        for provider in ('tunnel', 'go2'):
            with self.subTest(provider=provider):
                port = next(p for p in ports(2) if p != self.port)
                with self.launch('--dashboard-mode', 'external', '--simulate-telemetry', str(port),
                                 '--telemetry-provider', provider) as summary:
                    self.assertIn('合成传感服务', summary)
                    self.assertNotIn('private', summary)
                    self.assertEqual(request(self.backend, 'GET', '/')[0], 404)
                    auth = self.login()
                    end = time.monotonic() + 5
                    while True:
                        status, _, raw = request(self.backend, 'GET', '/api/telemetry/latest', auth)
                        self.assertEqual(status, 200)
                        data = json.loads(raw)
                        if data['link'] == 'connected':
                            break
                        self.assertLess(time.monotonic(), end, data['link'])
                        time.sleep(.05)
                    self.assertEqual(data['provider'], provider)
                    self.assertEqual(data['source'], dict(source_id='loopback-fixture', origin='synthetic',
                                     purpose='exercise', generation=None, robot_id=None, mission_id=None, target_id=None))
                    self.assertTrue(all(c['available'] for c in data['channels'].values()))
                    self.assertEqual(len(list(self.state.glob('telemetry-*/evidence/telemetry.sqlite3'))), 1)
                released(port)
                self.assertFalse(list(self.state.glob('telemetry-*')))
                self.assertFalse((self.state / 'evidence/telemetry.sqlite3').exists())

    def test_external_without_dashboard_then_restart_bundled_on_same_database(self):
        venv.EnvBuilder(symlinks=True).create(self.root / '.venv')
        for name in ('index.html', 'assets/inspection-missions.js', 'assets/dispatch-studio.js', 'frontend'):
            self.assertFalse((self.root / name).exists())
        with self.launch('--dashboard-mode', 'external') as summary:
            self.assertIn('同源入口', summary)
            self.assertIn('/auth/login?next=missions', summary)
            self.assertNotIn('/index.html', summary)
            self.assertNotIn(self.origin + '/auth/login', summary)
            self.assertNotIn('RoadWatch Demo', summary)
            for path in ('/', '/index.html', '/assets/inspection-missions.js', '/assets/demo-evidence/unregistered.jpg'):
                status, headers, _ = request(self.backend, 'GET', path)
                self.assertEqual((status, headers['X-RoadWatch-Error-Code']), (404, 'NOT_FOUND'))
            self.assertEqual(request(self.backend, 'GET', '/swarm.html')[2], (ROOT / 'swarm.html').read_bytes())
            self.assertEqual(json.loads(request(self.backend, 'GET', '/api/health')[2]), {'status': 'ok'})
            auth = self.login()
            catalog = json.loads(request(self.backend, 'GET', '/api/missions/catalog?mode=exercise', auth)[2])
            target = catalog['targets'][0]['target_id']
            create = dict(action_id='rollback-create', expected_revision=0, mode='exercise', title='回切复验',
                          targets=[dict(target_id=target, requirement='核对点位')])
            status, _, body = request(self.backend, 'POST', '/api/missions',
                                      auth | {'Content-Type': 'application/json'}, json.dumps(create))
            self.assertEqual(status, 201)
            mid = json.loads(body)['mission_id']
        for file in set(static.DASHBOARD.values()):
            shutil.copyfile(file, self.root / file.relative_to(ROOT))
        with self.launch() as summary:
            self.assertIn(self.origin + '/index.html', summary)
            self.assertEqual(request(self.backend, 'GET', '/')[2], (ROOT / 'index.html').read_bytes())
            self.assertEqual(request(self.backend, 'GET', '/assets/inspection-missions.js')[0], 200)
            self.assertEqual(request(self.backend, 'GET', '/assets/demo-evidence/unregistered.jpg')[0], 404)
            path = '/api/missions/' + mid
            self.assertEqual(request(self.backend, 'GET', path, auth)[0], 403)
            status, _, body = request(self.backend, 'GET', path, self.login())
            self.assertEqual(status, 200)
            detail = json.loads(body)
            self.assertEqual((detail['mission_id'], detail['targets'][0]['target_id']), (mid, target))
