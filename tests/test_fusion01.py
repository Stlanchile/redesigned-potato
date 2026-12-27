"""Loopback-only V2.1 adapter tests without simulator or system-wide dependencies."""
from argparse import Namespace
import base64
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlsplit

from fusion01 import bridge
from http_support import json_request, request, running
from mock_robot import JPEG
from robot_gateway import HEADER, STREAM_TYPE
from scripts import isolated_dev


def now(offset=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=offset)).isoformat()


def sample():
    stamp = now()
    return dict(images=dict(time=stamp, times=dict(rgb1=stamp, rgb2=stamp, thermal=stamp),
                            maximum_c=35.7, rgb1=True, rgb2=True, thermal=True, fps={'rgb1': 15}),
                gas={'time': stamp, 'readings': {'co': {'value': None, 'status': 'timeout'}}},
                recording=True, triggers=['smoke', 'gas', 'co', 'heat'], controls={'buzzer': True})


class Source(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.seen.append(self.path)
        payload = sample()
        if self.path == '/rgb1':
            payload['images']['image'] = base64.b64encode(self.server.jpeg).decode()
            payload['images']['times']['rgb1'] = now(self.server.offset)
        else:
            payload['images']['time'] = now(self.server.offset)
        data = json.dumps(payload).encode()
        self.send_response(self.server.status)
        self.send_header('Content-Type', self.server.kind)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class FusionAdapter(unittest.TestCase):
    def test_no_local_trust_shared_port_or_second_source(self):
        with TemporaryDirectory() as directory:
            for extra in [dict(auth='local_trusted'), dict(fusion_sim=8896),
                          dict(simulate_telemetry=18798), dict(telemetry_provider='go2')]:
                with self.subTest(extra=extra):
                    args = dict(port=8896, command='backend', dashboard_mode='external', auth='session',
                                fusion_sim=18796, telemetry_provider='tunnel', simulate_telemetry=None)
                    with self.assertRaisesRegex(isolated_dev.LaunchError, 'V2.1'):
                        isolated_dev.run(Namespace(**(args | extra)), Path(directory))

    def test_managed_launcher_checks_its_ports_before_starting_any_child(self):
        args = dict(port=5196, backend_port=8896, command='fusion01', dashboard_mode='external',
                    auth='session', sim_port=18796, live_port=18797, with_sim=True,
                    simulate_devices=True, telemetry_provider='tunnel')
        with TemporaryDirectory() as directory:
            for extra in [dict(sim_port=5196), dict(sim_port=8896), dict(live_port=18796),
                          dict(live_port=8896), dict(live_port=5196), dict(backend_port=5196)]:
                with self.subTest(extra=extra), self.assertRaises(isolated_dev.LaunchError):
                    isolated_dev.run(Namespace(**(args | extra)), Path(directory))

    def test_times_fail_closed(self):
        for bad in (now(-6), now(60), datetime.now().isoformat(), 'missing', None):
            with self.subTest(time=bad), self.assertRaises((ValueError, TypeError)):
                bridge.age(bad)
        self.assertLess(bridge.age(now()), 5)

    def test_trigger_mapping_does_not_guess_fault_or_unknown_values(self):
        raw = sample()
        translated = bridge.snapshot(raw)
        self.assertEqual(translated['controls']['alarms'], ['ch4', 'co', 'h2s', 'smoke', 'thermal'])
        self.assertNotIn('alarms', raw['controls'])
        self.assertEqual(translated['gas'], raw['gas'])
        raw['triggers'] = ['fault']
        self.assertEqual(bridge.snapshot(raw)['controls']['alarms'], [])
        raw['controls']['alarms'] = ['co']
        for raw['triggers'] in (None, ['bogus'], 'smoke'):
            self.assertNotIn('alarms', bridge.snapshot(raw)['controls'])
        raw['triggers'] = ['low']
        self.assertEqual(bridge.snapshot(raw)['controls']['alarms'], ['o2'])

    def test_only_read_simulation_routes_and_validate_frames(self):
        source = self.enterContext(running(ThreadingHTTPServer((bridge.HOST, 0), Source)))
        source.seen = []
        source.kind, source.status, source.jpeg, source.offset = 'application/json', 200, JPEG, 0
        env = self.enterContext(bridge.simulator(source.server_port))
        self.assertEqual(env['ROADWATCH_ROBOT_SOURCE'], 'mock')
        self.assertEqual(env['ROADWATCH_TELEMETRY_PURPOSE'], 'exercise')
        self.assertEqual(env['ROADWATCH_TELEMETRY_ORIGIN'], 'synthetic')
        target = urlsplit(env['ROADWATCH_ROBOT_BASE_URL'])
        self.assertEqual(target.hostname, bridge.HOST)
        self.assertEqual(str(target.port), env['ROADWATCH_TELEMETRY_LOCAL_PORT'])
        server = Namespace(server_port=target.port)
        status, value = json_request(server, 'GET', '/snapshot')
        self.assertEqual(status, 200)
        self.assertEqual(value['images']['maximum_c'], 35.7)
        self.assertEqual(value['gas']['readings']['co']['status'], 'timeout')
        self.assertTrue(json_request(server, 'GET', '/api/status')[1]['fresh'])
        status, meta, data = request(server, 'GET', '/api/frame')
        self.assertEqual((status, meta.get_content_type(), data), (200, 'image/jpeg', JPEG))
        with closing(HTTPConnection(bridge.HOST, target.port, timeout=2)) as conn:
            conn.request('GET', '/stream')
            with conn.getresponse() as response:
                self.assertEqual(response.headers['Content-Type'], STREAM_TYPE)
                self.assertEqual(HEADER.unpack(response.read(HEADER.size)), (1, len(JPEG)))
                self.assertEqual(response.read(len(JPEG)), JPEG)
        self.assertEqual(request(server, 'GET', '/sim')[0], 404)
        self.assertEqual(request(server, 'POST', '/sim/gas')[0], 501)
        self.assertEqual(set(source.seen), {'/sim', '/rgb1'})
        with self.assertRaises(ValueError):
            bridge.read(source.server_port, '/trigger/smoke')
        for field, bad in [('status', 301), ('kind', 'text/html'), ('offset', -10)]:
            previous = getattr(source, field)
            setattr(source, field, bad)
            for path in ['/api/frame', '/api/status', '/snapshot']:
                self.assertEqual(request(server, 'GET', path)[0], 503)
            setattr(source, field, previous)
        for source.jpeg in (JPEG[:-4], b'not a jpeg'):
            self.assertEqual(request(server, 'GET', '/api/frame')[0], 503)
