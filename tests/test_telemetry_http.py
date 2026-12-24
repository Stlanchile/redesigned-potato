"""Real loopback HTTP, listener lifetimes, failure containment and shared-seat receipts."""
from contextlib import contextmanager, redirect_stderr
from dataclasses import replace
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import StringIO
import json
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
from time import monotonic, sleep
import unittest
from unittest.mock import patch

from http_support import request, running
from roadwatch_config import load
from roadwatch_evaluation.missions import Scenario
from roadwatch_telemetry.client import Client, Failed, LIMIT
from roadwatch_telemetry.snapshot import normalize
from robot_gateway import RobotConfig, utc_now
from scripts.telemetry_fixture import provider, sample
from server import RoadWatchServer

TOKEN = 'disposable-synthetic-operator'
AUTH = {'Authorization': 'Bearer ' + TOKEN}
LATEST = '/api/telemetry/latest'
ALERTS = '/api/telemetry/alerts'
HISTORY = '/api/telemetry/history?channel=co'


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        server = self.server
        server.requests.append((self.command, self.path, dict(self.headers), monotonic()))
        try:
            if server.stall:
                server.waiting.set()
                server.release.wait(4)
            if server.slow:
                self.wfile.write(b'HTTP/1.1 200 OK\r\nX-Drip: ')
                for _ in range(60):
                    self.wfile.write(b'x')
                    sleep(.025)
                return
            self.send_response(server.status)
            self.send_header('Content-Type', server.mime)
            self.send_header('Location', '/control/never')
            raw = server.body
            data = raw if isinstance(raw, bytes) else json.dumps(raw).encode()
            if server.length:
                self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass

    do_POST = do_GET

    def log_message(self, *args):
        pass


@contextmanager
def upstream(body):
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    server.requests = []
    server.body, server.status, server.mime, server.length = body, 200, 'application/json', True
    server.slow = server.stall = False
    server.waiting = threading.Event()
    server.release = threading.Event()
    with running(server):
        try:
            yield server
        finally:
            server.release.set()


def wait(condition, timeout=4):
    end = monotonic() + timeout
    while monotonic() < end:
        result = condition()
        if result:
            return result
        sleep(.02)
    raise AssertionError('Loopback fixture timeout')


class Listener(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.now = datetime.now(timezone.utc)
        self.payload = sample(self.now)
        self.feed = self.enterContext(upstream(self.payload))

    def config(self, server=None, name='station', **overrides):
        settings = {'security.operator_token': TOKEN, 'server.port': 0, 'server.dashboard_mode': 'external',
                    'telemetry.enabled': True, 'telemetry.source_id': name, 'telemetry.origin': 'synthetic',
                    'telemetry.local_port': (server or self.feed).server_port,
                    'telemetry.interval_seconds': .2, 'telemetry.timeout_seconds': .5}
        return load(self.root / name, {}, settings | {'telemetry.'+k: v for k, v in overrides.items()})

    @contextmanager
    def listen(self, *args, **kwargs):
        config = self.config(*args, **kwargs)
        with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), settings=config)) as app:
            yield app
        if app.telemetry.enabled:
            self.assertFalse(app.telemetry.thread.is_alive())
            self.assertIsNone(app.telemetry.client.socket)
            self.assertTrue(app.telemetry.store.owner.closed)

    def fetch(self, app, path=LATEST, body=None, status=200, code=None, headers=AUTH):
        actual, meta, raw = request(app, 'GET' if body is None else 'POST', path,
                                    {**headers, 'Content-Type': 'application/json'},
                                    json.dumps(body).encode() if body is not None else None)
        self.assertEqual((actual, meta.get('X-RoadWatch-Error-Code')), (status, code), raw[:256])
        self.assertRegex(meta['X-Request-ID'], r'^[a-f0-9]{32}$')
        self.assertEqual(meta['Cache-Control'], 'no-store')
        return json.loads(raw)

    def test_t01_off_by_default_and_independent_offline(self):
        self.assertFalse(load(environ={})['telemetry.enabled'])
        with self.listen(enabled=False) as app:
            self.assertIsNone(app.telemetry.thread)
            self.assertEqual(self.fetch(app)['link'], 'disabled')
            self.assertEqual(self.fetch(app, HISTORY)['items'], [])
            self.assertEqual(self.fetch(app, ALERTS)['pending_count'], 0)
            self.assertFalse(app.telemetry.store.path.exists())
            self.assertEqual(self.feed.requests, [])
        with socket.socket() as reserved:
            reserved.bind(('127.0.0.1', 0))
            with self.listen(local_port=reserved.getsockname()[1]) as app:
                wait(lambda: app.telemetry.latest()['link'] == 'offline')
                for route in ('health', 'work-orders', 'missions', 'notifications', 'runtime/capabilities'):
                    self.fetch(app, '/api/' + route)
                self.assertFalse(self.fetch(app)['channels']['co']['available'])
                self.assertFalse(app.settings['sensors.enabled'])
                self.assertIsNone(app.swarm)
                self.assertFalse(app.evidence.database.exists())

    def test_t01_self_connection_is_rejected_and_releases_the_port(self):
        with socket.socket() as reserved:
            reserved.bind(('127.0.0.1', 0))
            address = reserved.getsockname()
        with self.assertRaisesRegex(ValueError, 'different local ports'):
            RoadWatchServer(address, RobotConfig(), settings=self.config(local_port=address[1]))
        with running(RoadWatchServer(address, RobotConfig(), settings=self.config(enabled=False))) as app:
            self.assertEqual(self.fetch(app)['link'], 'disabled')
        self.assertEqual(self.feed.requests, [])

    def test_t01_auxiliary_lock_isolation_and_read_only_archive(self):
        self.payload['controls']['alarms'] = ['smoke']
        with self.listen(interval_seconds=10) as owner:
            wait(lambda: owner.telemetry.latest()['link'] == 'connected')
            item, = self.fetch(owner, ALERTS)['items']
            path = ALERTS + '/' + item['alert_id'] + '/reviews'
            body = dict(action_id='before-pause', action='note', expected_version=1, note='待复核')
            saved = self.fetch(owner, path, body)
            second = RoadWatchServer(('127.0.0.1', 0), RobotConfig(), settings=self.config())
            self.addCleanup(second.server_close)
            with running(second):
                self.assertEqual(self.fetch(second)['link'], 'storage_error')
                self.fetch(second, ALERTS, status=503, code='STORAGE_UNAVAILABLE')
                for endpoint in ('health', 'missions', 'notifications', 'work-orders'):
                    self.fetch(second, '/api/'+endpoint)
            self.assertEqual(len(self.feed.requests), 1)
        with self.listen(enabled=False) as archive:
            self.assertEqual(self.fetch(archive)['link'], 'disabled')
            self.assertEqual(self.fetch(archive, ALERTS)['pending_count'], 1)
            self.assertTrue(self.fetch(archive, HISTORY)['items'])
            self.assertEqual(self.fetch(archive, path, dict(action='lookup', action_id='before-pause')), saved)
            self.fetch(archive, path, dict(body, action_id='after-pause', expected_version=2), 409, 'STATE_CONFLICT')
            self.assertEqual(len(self.feed.requests), 1)
        with self.listen(enabled=False, robot_id='other') as different:
            self.assertEqual(self.fetch(different, ALERTS)['pending_count'], 0)
            self.fetch(different, path, dict(action='lookup', action_id='before-pause'), 404, 'NOT_FOUND')

    def test_t01_waiting_for_another_writer_is_not_a_source_outage(self):
        self.payload['controls']['alarms'] = ['smoke']
        with self.listen() as owner:
            wait(lambda: owner.telemetry.latest()['link'] == 'connected')
            first, = self.fetch(owner, ALERTS)['items']
            standby = self.enterContext(self.listen())
            wait(lambda: standby.telemetry.latest()['last_poll'])
            self.assertEqual(self.fetch(standby)['link'], 'storage_error')
            waiting = standby.telemetry.latest()['last_poll']
            wait(lambda: owner.telemetry.latest()['last_poll'] > waiting)
            last = owner.telemetry.latest()['last_poll']
        wait(lambda: standby.telemetry.latest()['link'] == 'connected')
        item, = self.fetch(standby, ALERTS)['items']
        self.assertEqual((item['alert_id'], item['version']), (first['alert_id'], first['version']))
        gap, = [v for v in self.fetch(standby, HISTORY)['items'] if v['kind'] == 'gap']
        self.assertEqual(gap['reason'], 'interrupted')
        self.assertLessEqual(last, gap['at'])
        self.assertLessEqual(gap['at'], gap['ended_at'])

    def test_t01_recovery_marks_the_storage_gap_without_losing_the_episode(self):
        self.payload['controls']['alarms'] = ['smoke']
        with self.listen() as app:
            wait(lambda: app.telemetry.latest()['link'] == 'connected')
            first, = self.fetch(app, ALERTS)['items']
            with patch.object(app.telemetry.store, 'record', side_effect=sqlite3.OperationalError('PRIVATE')):
                wait(lambda: app.telemetry.latest()['link'] == 'storage_error')
                self.assertFalse(self.fetch(app)['channels']['thermal']['available'])
                self.fetch(app, '/api/notifications')
            wait(lambda: app.telemetry.latest()['link'] == 'connected')
            current, = self.fetch(app, ALERTS)['items']
            self.assertEqual(first['alert_id'], current['alert_id'])
            self.assertEqual([v['state'] for v in current['changes']], ['reported','unknown','reported'])
            gap, = [i for i in self.fetch(app,HISTORY)['items'] if i['kind'] == 'gap']
            self.assertEqual(gap['reason'], 'storage_error')
            self.assertTrue(gap['ended_at'])

    def test_t02_same_payload_both_routes_without_proxy_control_or_fallback(self):
        proxy = self.enterContext(upstream({'gas': None}))
        normalized = []
        with patch.dict('os.environ', {'HTTP_PROXY': 'http://127.0.0.1:' + str(proxy.server_port), 'NO_PROXY': ''}):
            for provider, path in [('tunnel', '/snapshot'), ('go2', '/api/v1/live?channel=snapshot')]:
                conf = self.config(provider=provider)
                client = Client(conf)
                normalized.append(normalize(client.fetch(), self.now, conf))
                self.feed.status = 503
                with self.assertRaises(Failed):
                    client.fetch()
                client.stop()
                self.feed.status = 200
                calls = self.feed.requests[-2:]
                self.assertEqual([(m, p) for m, p, *_ in calls], [('GET', path)]*2)
                self.assertTrue(all('X-Inspection-Control' not in h and 'Authorization' not in h for _, _, h, _ in calls))
        self.assertEqual(normalized[0], normalized[1])
        self.assertEqual(len(self.feed.requests), 4)
        self.assertFalse(proxy.requests)
        for kwargs in [{'provider': 'auto'}, {'source_id': '127.0.0.1:8765'}, {'source_id': ''},
                       {'local_port': -1}, {'local_port': 65536}, {'purpose': 'field'}, {'origin': 'esp32'},
                       {'interval_seconds': 0}, {'gas_ttl': 'nan'}, {'timeout_seconds': -1}, {'retention_days': 0}]:
            with self.subTest(config=kwargs), self.assertRaises(ValueError):
                self.config(**kwargs)
        with self.assertRaises(ValueError):
            load(environ={'ROADWATCH_TELEMETRY_URL': 'http://127.0.0.1/'})

    def test_t02_standard_library_probe_routes_and_exit_codes(self):
        script = Path(__file__).resolve().parents[1] / 'roadwatch_sensor_probe.py'

        def probe(server, mode, code):
            run = subprocess.run([sys.executable, '-B', '-S', str(script), '--source', mode,
                                  '--port', str(server.server_port), '--interval', '.04'],
                                 cwd=self.root, capture_output=True, text=True, timeout=5)
            self.assertEqual(run.returncode, code, run.stderr)
            self.assertNotIn('127.0.0.1', run.stdout)
            return json.loads(run.stdout)

        for mode in ('go2','tunnel'):
            calls = []

            def payload():
                calls.append(True)
                return sample(datetime.now(timezone.utc))

            with running(provider(payload, mode)) as server:
                self.assertEqual(probe(server, mode, 0)['result'], 'advanced')
                self.assertEqual(len(calls), 2)
        self.assertEqual(probe(self.feed, 'tunnel', 2)['result'], 'check_data_or_clock')
        self.assertEqual(len(self.feed.requests), 2)
        self.feed.body = b'PRIVATE'
        self.assertEqual(probe(self.feed, 'go2', 1)['reason'], 'invalid_response')
        self.assertEqual([(m,p) for m,p,*_ in self.feed.requests],
                         [('GET','/snapshot')]*2+[('GET','/api/v1/live?channel=snapshot')])
        self.assertFalse(list(self.root.rglob('*.sqlite3')))

    def test_t05_missing_and_stale_on_200_no_sensitive_pass_through(self):
        secret = 'PRIVATE_SENSOR_DETAIL'
        self.payload['gas']['readings']['co'].update(value=None, status='read_error', message=secret)
        self.payload['images']['image'] = secret
        self.payload['controls'].update(alarms=['co'], secret=secret)
        stream = StringIO()
        with redirect_stderr(stream), self.listen() as app:
            wait(lambda: app.telemetry.latest()['link'] == 'connected')
            data = self.fetch(app)
            self.assertEqual(data['channels']['co']['module_status'], 'read_error')
            self.assertTrue(data['channels']['ch4']['available'])
            for response in (data, self.fetch(app, HISTORY), self.fetch(app, ALERTS)):
                self.assertNotIn(secret, json.dumps(response))
                self.assertNotIn('127.0.0.1', json.dumps(response))
                self.assertNotIn('"image"', json.dumps(response))
            self.feed.body = dict(gas=None, images=None, controls=None, recording=False)
            wait(lambda: app.telemetry.latest()['recording'] is False)
            data = self.fetch(app)
            self.assertEqual(data['link'], 'connected')
            self.assertTrue(all(v['quality'] == 'missing' for v in data['channels'].values()))
            self.assertIsNone(data['controls']['alarms'])
            self.assertEqual(self.fetch(app, ALERTS)['pending_count'], 1)
        self.assertNotIn(secret, stream.getvalue())

    def test_t08_field_requires_an_authoritative_clock_on_the_managed_original(self):
        # Offline branch coverage only. No real camera or bridge is opened.
        for timed in (False, True):
            name = 'clock-'+str(int(timed))
            case = Scenario(self.root / name)
            case.config = RobotConfig(source='robot')
            case.now = utc_now()
            if timed:
                capture = case.capture
                case.capture = lambda: replace(capture(), source_capture_time=case.now)
            case.start('P02-LIN', mode='field')
            event = case.abnormal('P02-LIN')
            registration = dict(mission_id=case.mid, target_id='P02-LIN')
            selection = dict(registration, mode='field', incident_id=event['event_id'], observed_at=case.now,
                             evidence_id=event['evidence_id'], observation_id=event['observation_id'])
            self.feed.body = sample(datetime.now(timezone.utc), alarms=['co'])
            settings = self.config(name=name, origin='physical', purpose='field', robot_id=case.config.robot_id,
                                   interval_seconds=10, **registration)
            with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), case.store.root, settings=settings)) as app:
                wait(lambda: app.telemetry.latest()['link'] == 'connected')
                item, = self.fetch(app, ALERTS)['items']
                path = ALERTS+'/'+item['alert_id']+'/reviews'
                data = dict(action='link', note='隔离时间测试', action_id='field', expected_version=item['version'],
                            association=selection)
                if timed:
                    receipt = self.fetch(app, path, data)
                    self.assertEqual(receipt['association']['photo_clock'], 'source_capture_time')
                else:
                    self.fetch(app, path, data, 409, 'EVIDENCE_CONFLICT')
                    self.assertEqual(self.fetch(app, ALERTS)['pending_count'], 1)
                self.assertEqual(self.fetch(app, '/api/work-orders?incident_id='+event['event_id'])['total'],0)

    def test_t09_bounded_transport_and_malformed_json(self):
        client = Client(self.config(timeout_seconds=.2))
        for http, mime, body, reason, length in (
                (302, 'application/json', {}, 'http_error', True), (200, 'text/html', {}, 'invalid_response', True),
                (200, 'application/json', b'{' + b'x'*LIMIT, 'too_large', True),
                (200, 'application/json', b'{' + b'x'*LIMIT, 'too_large', False),
                (200, 'application/json', b'PRIVATE', 'invalid_response', True),
                (200, 'application/json', b'{"gas":NaN}', 'invalid_response', True),
                (200, 'application/json', b'{"gas":null,"gas":1}', 'invalid_response', True),
                (200, 'application/json', b'{"gas":"\xff"}', 'invalid_response', True),
                (200, 'application/json', b'[1,2]', 'invalid_response', True)):
            self.feed.status, self.feed.mime, self.feed.body, self.feed.length = http, mime, body, length
            with self.assertRaisesRegex(Failed, '^' + reason + '$'):
                client.fetch()
        self.feed.slow = True
        before = monotonic()
        with self.assertRaisesRegex(Failed, 'timeout'):
            client.fetch()
        self.assertLess(monotonic()-before, 1.0)
        client.stop()
        self.assertEqual({r[1] for r in self.feed.requests}, {'/snapshot'})

    def test_t09_two_listeners_get_cache_and_interrupted_stop(self):
        other = self.enterContext(upstream(sample(self.now, alarms=['smoke'])))
        other.body['gas']['readings']['co']['value'] = '9.0'
        with self.listen(interval_seconds=10) as first:
            with self.listen(other, 'second', provider='go2', interval_seconds=10) as second:
                for app, expected, count in ((first, 4, 0), (second, 9, 1)):
                    wait(lambda: app.telemetry.latest()['link'] == 'connected')
                    for _ in range(8):
                        self.assertEqual(self.fetch(app)['channels']['co']['value'], expected)
                        self.assertEqual(self.fetch(app, ALERTS)['pending_count'], count)
                    self.assertEqual(len(self.fetch(app, HISTORY)['items']), 1)
                self.assertEqual(len(self.feed.requests), 1)
                self.assertEqual(len(other.requests), 1)
                self.assertEqual(other.requests[0][1], '/api/v1/live?channel=snapshot')
            self.assertTrue(first.telemetry.thread.is_alive())
        self.feed.stall = True
        with self.listen(timeout_seconds=9) as app:
            self.assertTrue(self.feed.waiting.wait(2))
            before = monotonic()
        self.assertLess(monotonic()-before, 1)
        self.feed.release.set()

    def test_t09_stop_with_an_unaccepted_loopback_connection(self):
        # Keep the first connection queued without accepting it. A blocked
        # connect must not hold up shutdown for the configured nine seconds.
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen(0)
            with socket.create_connection(listener.getsockname(), timeout=1):
                with self.listen(local_port=listener.getsockname()[1], timeout_seconds=9) as app:
                    wait(lambda: app.telemetry.client.socket is not None)
                    self.assertEqual(self.fetch(app)['link'], 'waiting')
                    before = monotonic()
                self.assertLess(monotonic()-before, 1)

    def test_t09_backoff_and_reconnection(self):
        self.feed.status = 503
        with self.listen() as app:
            wait(lambda: len(self.feed.requests) >= 3)
            a, b, c = [r[3] for r in self.feed.requests[:3]]
            self.assertGreaterEqual(b-a, .18)
            self.assertGreaterEqual(c-b, .38)
            self.feed.status = 200
            wait(lambda: app.telemetry.latest()['link'] == 'connected')
            rows = self.fetch(app, HISTORY)['items']
            gaps = [r for r in rows if r['kind'] == 'gap']
            self.assertEqual(len(gaps), 1)
            self.assertEqual(gaps[0]['reason'], 'http_error')
            self.assertTrue(gaps[0]['ended_at'])
            self.assertTrue(all(r[1] == '/snapshot' for r in self.feed.requests))

    def test_t11_auth_origin_idempotency_receipts_and_errors(self):
        self.payload['controls']['alarms'] = ['smoke']
        with self.listen(interval_seconds=10) as app:
            wait(lambda: app.telemetry.latest()['link'] == 'connected')
            item, = self.fetch(app, ALERTS)['items']
            path = ALERTS + '/' + item['alert_id'] + '/reviews'
            for url, body in ((LATEST, None), (HISTORY, None), (ALERTS, None), (path, {})):
                self.fetch(app, url, body, 403, 'AUTH_REQUIRED', headers={})
                self.fetch(app, url, body, 403, 'ORIGIN_REJECTED', headers=dict(AUTH, Origin='https://invalid.example'))
            for query in ('?channel=co&channel=h2s', '?url=x', '?channel=smoke', '?start=0', '?channel=co&end=x'):
                self.fetch(app, '/api/telemetry/history'+query, status=400, code='INVALID_REQUEST')
            self.fetch(app, LATEST+'?url=controlled', status=400, code='INVALID_REQUEST')
            before = self.fetch(app, '/api/notifications')
            data = dict(action_id='receipt-1', action='review', note='复核', expected_version=item['version'])
            original = app.telemetry.reviews._commit

            def lost(*args):
                original(*args)
                raise sqlite3.OperationalError('DO_NOT_ECHO')

            with patch.object(app.telemetry.reviews, '_commit', lost):
                status, headers, raw = request(app, 'POST', path, {**AUTH,'Content-Type':'application/json'},
                                               json.dumps(data).encode())
                self.assertEqual((status, headers['X-RoadWatch-Error-Code'], headers['X-RoadWatch-Recovery']),
                                 (503, 'WRITE_RESULT_UNKNOWN', 'CHECK_RESULT'))
                self.assertNotIn(b'DO_NOT_ECHO', raw)
            receipt = self.fetch(app, path, dict(action_id='receipt-1', action='lookup'))
            self.assertEqual(receipt, self.fetch(app, path, data))
            self.fetch(app, path, dict(data, note='不同'), 409, 'ACTION_ID_CONFLICT')
            self.fetch(app, path, dict(data, action_id='other'), 409, 'REVISION_CONFLICT')
            self.fetch(app, path, dict(action_id='missing', action='lookup'), 404, 'NOT_FOUND')
            self.assertEqual(self.fetch(app, ALERTS)['pending_count'], 0)
            self.assertEqual(self.fetch(app, '/api/notifications')['unread_count'], before['unread_count'])
            self.assertFalse(app.evidence.database.exists() or app.dispatch_store.path.exists())
            self.assertEqual(len(self.feed.requests), 1)
