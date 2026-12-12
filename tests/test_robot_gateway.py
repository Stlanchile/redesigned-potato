import base64
import json
import os
import threading
import time
import unittest
from contextlib import ExitStack, contextmanager
from http.client import HTTPConnection
from unittest.mock import patch

from mock_robot import JPEG, PNG, MockRobot
from robot_gateway import HEADER, RobotConfig, valid_jpeg, valid_png
from server import RoadWatchServer


def wait_for(read, predicate, timeout=4):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = read()
        if predicate(value):
            return value
        time.sleep(0.02)
    raise AssertionError(f'condition did not become true, last value: {value!r}')


@contextmanager
def running(server):
    worker = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.02})
    worker.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        worker.join(2)


class RobotConfigTests(unittest.TestCase):
    def test_env_defaults_and_validation(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(RobotConfig.from_env().enabled)
            self.assertEqual(RobotConfig.from_env().source, 'robot')
        with patch.dict(os.environ, {'ROBOT_ENABLED': 'true', 'ROBOT_ID': 'Mock_01',
                                     'ROBOT_BASE_URL': 'http://127.0.0.1:18765',
                                     'ROBOT_SOURCE': 'mock', 'ROBOT_READ_TIMEOUT': '0.5'}, clear=True):
            config = RobotConfig.from_env()
            self.assertTrue(config.enabled)
            self.assertEqual(config.robot_id, 'Mock_01')
            self.assertEqual(config.base_url, 'http://127.0.0.1:18765')
            self.assertEqual(config.source, 'mock')
            self.assertEqual(config.read_timeout, 0.5)
        for key, value in [('ROBOT_ID', '../robot'), ('ROBOT_ENABLED', '1'),
                           ('ROBOT_BASE_URL', 'http://invalid:port'), ('ROBOT_BASE_URL', 'file:///etc'),
                           ('ROBOT_BASE_URL', 'http://user@robot'), ('ROBOT_BASE_URL', 'http://robot/path'),
                           ('ROBOT_STATUS_INTERVAL', 'nan'), ('ROBOT_RECONNECT_MAX_DELAY', '0'),
                           ('ROBOT_SOURCE', 'demo')]:
            with self.subTest(key=key, value=value), patch.dict(os.environ, {key: value}, clear=True):
                with self.assertRaises(ValueError):
                    RobotConfig.from_env()

    def test_image_envelopes(self):
        self.assertTrue(valid_jpeg(JPEG))
        self.assertTrue(valid_png(PNG))
        for invalid in (b'', JPEG[:-2], b'\xff\xd8\xffgarbage\xff\xd9', PNG):
            self.assertFalse(valid_jpeg(invalid))
        for invalid in (b'', PNG[:-1], PNG[:-1] + b'\x00', PNG + b'\x00', JPEG):
            self.assertFalse(valid_png(invalid))


class GatewayTests(unittest.TestCase):
    prefix = '/api/robots/TRON1-01/'

    @contextmanager
    def fixture(self, scenario='jpeg', enabled=True, **overrides):
        with running(MockRobot(scenario=scenario)) as mock:
            options = dict(status_interval=0.06, connect_timeout=0.3, read_timeout=0.25,
                           max_frame_age=0.35, reconnect_max_delay=0.2)
            options.update(overrides)
            config = RobotConfig(enabled=enabled, source='mock',
                                 base_url=f'http://127.0.0.1:{mock.server_port}', **options)
            with running(RoadWatchServer(('127.0.0.1', 0), config)) as app:
                yield mock, app

    def request(self, app, path, method='GET', payload=None):
        client = HTTPConnection('127.0.0.1', app.server_port, timeout=2)
        try:
            headers = {'Content-Type': 'application/json'} if payload is not None else {}
            client.request(method, path, json.dumps(payload) if payload is not None else None, headers)
            with client.getresponse() as response:
                return response.status, dict(response.getheaders()), response.read()
        finally:
            client.close()

    def status(self, app):
        return json.loads(self.request(app, self.prefix + 'status')[2])

    @contextmanager
    def stream(self, app):
        client = HTTPConnection('127.0.0.1', app.server_port, timeout=2)
        try:
            client.request('GET', self.prefix + 'stream')
            with client.getresponse() as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.getheader('Content-Type'), 'application/octet-stream')
                yield response
        finally:
            client.close()

    def read_frame(self, response):
        kind, size = HEADER.unpack(response.read(HEADER.size))
        image = response.read(size)
        self.assertEqual(len(image), size)
        return kind, image

    def test_fragmented_jpeg_png_fanout_and_existing_routes(self):
        with self.fixture() as (mock, app):
            status = wait_for(lambda: self.status(app), lambda item: item['state'] == 'live')
            self.assertEqual(status['source'], 'mock')
            self.assertTrue(status['http_reachable'] and status['camera_fresh'] and status['gateway_frame_fresh'])
            self.assertEqual(status['topic'], '/camera0/color/image_raw/compressed')
            self.assertEqual(status['ros_version'], 2)
            self.assertNotIn('save_dir', status['source_status'])
            with ExitStack() as streams:
                seats = [streams.enter_context(self.stream(app)) for _ in range(4)]
                for response in seats:
                    self.assertEqual(self.read_frame(response), (1, JPEG))
                mock.choose('png')
                status = wait_for(lambda: self.status(app), lambda item: item['codec'] == 'png')
                self.assertGreater(status['fps'], 0)
                for response in seats:
                    frame = self.read_frame(response)
                    while frame[0] == 1:
                        frame = self.read_frame(response)
                    self.assertEqual(frame, (2, PNG))
                code, headers, image = self.request(app, self.prefix + 'frame')
                self.assertEqual((code, headers['Content-Type'], image), (200, 'image/png', PNG))
                self.assertGreater(int(headers['X-Frame-Sequence']), 0)
                self.assertTrue(headers['X-Frame-Received-At'].endswith('Z'))
                self.assertEqual(headers['Cache-Control'], 'no-store')
                self.assertEqual((mock.connections, mock.active, mock.peak), (1, 1, 1))
            listing = json.loads(self.request(app, '/api/robots')[2])
            self.assertEqual([robot['id'] for robot in listing['robots']], ['TRON1-01'])
            self.assertEqual(self.request(app, '/api/robots/unknown/status')[0], 404)
            self.assertEqual(self.request(app, '/api/robots/TRON1-01/reconnect', 'POST')[0], 404)
            self.assertEqual(self.request(app, self.prefix + 'status?url=http://example.invalid')[0], 200)
            for path in ('/', '/api/events', '/api/charts', '/assets/robot-camera.js', '/assets/robot-camera.css'):
                self.assertEqual(self.request(app, path)[0], 200, path)
            payload = {'source': 'TEST', 'image': 'data:image/png;base64,' + base64.b64encode(PNG).decode()}
            self.assertEqual(self.request(app, '/api/events', 'POST', payload)[0], 201)
            self.assertEqual(json.loads(self.request(app, '/api/events')[2])['events'][-1]['source'], 'TEST')
            self.assertEqual(self.request(app, '/api/charts', 'POST', {'action': 'reset'})[0], 200)

    def test_idle_heartbeats_and_stale_frame(self):
        with self.fixture('idle') as (mock, app), self.stream(app) as response:
            idle = wait_for(lambda: self.status(app), lambda item: item['state'] == 'camera_unavailable')
            self.assertTrue(idle['http_reachable'])
            self.assertFalse(idle['camera_fresh'] or idle['gateway_frame_fresh'])
            self.assertEqual(idle['frames'], 0)
            self.assertEqual(self.read_frame(response), (0, b''))
            self.assertEqual(mock.connections, 1)
            mock.choose('jpeg')
            self.assertEqual(self.read_frame(response), (1, JPEG))
            mock.choose('stale')
            expired = wait_for(lambda: self.status(app), lambda item: item['state'] == 'stale')
            self.assertTrue(expired['camera_fresh'])
            self.assertFalse(expired['gateway_frame_fresh'])
            self.assertIsNotNone(expired['received_at'])
            self.assertGreaterEqual(expired['age_s'], expired['max_frame_age_s'])
            self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
            frame = self.read_frame(response)
            while frame[0] != 0:
                frame = self.read_frame(response)
            self.assertEqual(frame, (0, b''))
            self.assertEqual(mock.connections, 1)

    def test_bad_frames_are_rejected_and_recover(self):
        for scenario in ('bad-length', 'bad-type', 'bad-heartbeat', 'bad-image', 'bad-png', 'truncated'):
            with self.subTest(scenario=scenario), self.fixture(scenario) as (mock, app):
                failed = wait_for(lambda: self.status(app), lambda item: item['rejected'] > 0)
                self.assertEqual(failed['frames'], 0)
                self.assertTrue(failed['stream_error'])
                self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
                mock.choose('png')
                wait_for(lambda: self.status(app), lambda item: item['state'] == 'live')
                self.assertEqual(self.request(app, self.prefix + 'frame')[2], PNG)

    def test_read_timeout_eof_and_recovery(self):
        with self.fixture() as (mock, app), self.stream(app) as response:
            self.assertEqual(self.read_frame(response), (1, JPEG))
            baseline = self.status(app)['frames']
            mock.choose('disconnect')
            lost = wait_for(lambda: self.status(app), lambda item: item['stream_state'] == 'reconnecting')
            self.assertTrue(lost['http_reachable'] and lost['camera_fresh'])
            self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
            mock.choose('silent')
            timed_out = wait_for(lambda: self.status(app),
                                 lambda item: 'timed out' in (item['stream_error'] or ''))
            self.assertGreater(timed_out['reconnects'], 1)
            mock.choose('png')
            recovered = wait_for(lambda: self.status(app), lambda item: item['state'] == 'live')
            self.assertGreater(recovered['frames'], baseline)
            self.assertEqual(recovered['codec'], 'png')
            self.assertIsNone(recovered['stream_error'])
            for _ in range(30):
                frame = self.read_frame(response)
                if frame == (2, PNG):
                    break
            self.assertEqual(frame, (2, PNG))

    def test_unreachable_status_errors_and_disabled(self):
        for scenario in ('status-error', 'bad-status'):
            with self.subTest(scenario=scenario), self.fixture(scenario) as (_mock, app):
                result = wait_for(lambda: self.status(app), lambda item: item['status_error'] is not None)
                self.assertTrue(result['http_reachable'])
                self.assertIsNone(result['camera_fresh'])
                self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
        with self.fixture(enabled=False) as (mock, app):
            self.assertEqual(self.status(app)['state'], 'disabled')
            self.assertIsNone(self.status(app)['http_reachable'])
            self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
            self.assertEqual(self.request(app, self.prefix + 'stream')[0], 503)
            self.assertEqual(mock.connections, 0)
        mock = MockRobot()
        port = mock.server_port
        mock.server_close()
        with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(
                enabled=True, base_url=f'http://127.0.0.1:{port}', status_interval=0.05,
                connect_timeout=0.2, read_timeout=0.3, reconnect_max_delay=0.1))) as app:
            result = wait_for(lambda: self.status(app), lambda item: item['state'] == 'offline')
            self.assertFalse(result['http_reachable'])
            self.assertIsNone(result['camera_fresh'])
            with running(MockRobot(port, 'png')):
                wait_for(lambda: self.status(app), lambda item: item['state'] == 'live')

    def test_shutdown_interrupts_an_idle_read_and_finishes_stream(self):
        with self.fixture('silent', read_timeout=4) as (mock, app), self.stream(app) as response:
            wait_for(lambda: mock.active, bool)
            app.robot.close()
            self.assertTrue(all(not worker.is_alive() for worker in app.robot._threads))
            self.assertEqual(response.read(), b'')
            mock.choose('idle')
            wait_for(lambda: mock.active, lambda value: value == 0)
        self.assertTrue(mock.stopping.is_set())

    def test_reopen_does_not_publish_the_previous_connection_frame(self):
        with self.fixture(max_frame_age=3) as (mock, app):
            wait_for(app.robot.status, lambda item: item['state'] == 'live')
            mock.choose('disconnect')
            lost = wait_for(app.robot.status, lambda item: item['stream_state'] == 'reconnecting')
            mock.choose('heartbeat')
            waiting = wait_for(app.robot.status, lambda item: item['state'] == 'waiting')
            self.assertTrue(waiting['gateway_frame_fresh'])
            self.assertEqual(waiting['received_at'], lost['received_at'])
            self.assertEqual(self.request(app, self.prefix + 'frame')[0], 503)
            with self.stream(app) as response:
                self.assertEqual(self.read_frame(response), (0, b''))

    def test_exponential_backoff_is_capped(self):
        with running(MockRobot(scenario='disconnect')) as mock:
            config = RobotConfig(enabled=True, base_url=f'http://127.0.0.1:{mock.server_port}',
                                 reconnect_max_delay=1, status_interval=0.05)
            with running(RoadWatchServer(('127.0.0.1', 0), config)) as app:
                first = wait_for(app.robot.status, lambda item: item['reconnects'] == 1)
                second = wait_for(app.robot.status, lambda item: item['reconnects'] == 2)
                third = wait_for(app.robot.status, lambda item: item['reconnects'] == 3)
                self.assertTrue(0.3 < first['retry_in_s'] <= 0.5)
                self.assertTrue(0.7 < second['retry_in_s'] <= 1.0)
                self.assertTrue(0.7 < third['retry_in_s'] <= 1.0)


class BridgeContinuity(unittest.TestCase):
    def test_compressed_status_and_direct_transport(self):
        from robot_gateway import RobotGateway, status_fields, read_status
        fields = status_fields(dict(fresh=True, ros_version='2', ros_format='jpeg compressed bgr8',
                                    age_s=0.1, last_error='private upstream'))
        self.assertEqual((fields['ros_version'], fields['last_error']), (2, 'bridge_error'))
        self.assertEqual(fields['ros_format'], 'jpeg compressed bgr8')
        with running(MockRobot()) as robot, patch.dict(os.environ, {
            'http_proxy': 'http://127.0.0.1:1', 'no_proxy': '', 'NO_PROXY': '',
        }):
            gateway = RobotGateway(RobotConfig(enabled=True, source='mock',
                                   base_url=f'http://127.0.0.1:{robot.server_port}'))
            with gateway._request('/api/status', 'application/json') as response:
                self.assertTrue(read_status(response, 2)['fresh'])


    def test_bridge_redirect_stays_on_configured_origin(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from robot_gateway import RobotGateway

        class Redirect(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(302)
                self.send_header('Location', destination)
                self.end_headers()

        with running(MockRobot()) as target, running(ThreadingHTTPServer(('127.0.0.1', 0), Redirect)) as bridge:
            destination = f'http://127.0.0.1:{target.server_port}/api/frame'
            gateway = RobotGateway(RobotConfig(enabled=True, source='mock',
                                   base_url=f'http://127.0.0.1:{bridge.server_port}'))
            with gateway._request('/api/status', 'application/json') as response:
                self.assertEqual(response.status, 302)
            self.assertEqual(target.frame_requests, 0)


if __name__ == '__main__':
    unittest.main()
