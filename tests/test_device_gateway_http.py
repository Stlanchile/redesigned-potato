"""Session-authenticated loopback demonstration with no feedback HTTP routes."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from http_support import json_request, running
from mock_robot import JPEG
from roadwatch_app.assembly import RoadWatchServer
from roadwatch_config import load
from roadwatch_devices.simulation import ASSET, ControlledSimulator, IndicatorVerifier, Simulator
from roadwatch_evaluation.missions import Scenario
from robot_gateway import RobotConfig

BASE = '/api/device-operations'


class GatewayHTTP(unittest.TestCase):
    demo = False

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.scene = Scenario(self.root, JPEG)
        self.scene.start(ASSET)
        self.incident = self.scene.abnormal(ASSET)['event_id']
        self.sim = ControlledSimulator()
        self.settings = load(self.root, {}, {'security.mode': 'session', 'security.session_secret': 'x'*32,
                                             'security.login_password': 'y'*20})

    def listener(self):
        return RoadWatchServer(('127.0.0.1', 0), RobotConfig(), self.scene.store.root,
                               settings=self.settings, simulate_devices=True)

    @contextmanager
    def serve(self):
        with running(self.listener()) as server:
            self.server = server
            server.devices.delayed = self.sim
            server.devices.clock = lambda: self.scene.now
            self.headers = {'Cookie': 'rw_session='+server.sessions.issue(),
                            'Origin': f'https://127.0.0.1:{server.server_port}'}
            yield

    def api(self, path, body=None):
        code, result = json_request(self.server, 'GET' if body is None else 'POST', path, body, **self.headers)
        self.assertEqual(code, 201 if path == BASE and body else 200, result)
        return result

    def stream(self, cursor):
        conn = HTTPConnection('127.0.0.1', self.server.server_port, timeout=4)
        self.addCleanup(conn.close)
        conn.request('GET', self.path+'/stream?after=0', headers=self.headers | {'Last-Event-ID': str(cursor)})
        response = self.enterContext(conn.getresponse())
        self.assertEqual(response.status, 200)
        return response

    def event(self, stream, seq, state):
        while line := stream.readline():
            if line.startswith(b'data: '):
                item = json.loads(line[6:])
                self.assertEqual((item['sequence'], item['state']), (seq, state))
                self.assertEqual(item['event_id'], self.oid+'/'+str(seq))
                self.assertEqual(item['incident_id'], self.incident)
                return
        self.fail('missing event')

    def snapshot(self, seq, state, source='GET'):
        detail = self.api(self.path)
        self.assertEqual((detail['revision'], detail['state']), (seq, state))
        device = next(d for d in self.api('/api/devices')['devices'] if d['device_id'] == 'sim-success')
        self.assertEqual(device['outstanding'], self.cid if state in
                         ('dispatched', 'acknowledged', 'readback_received') else None)
        self.assertEqual(device['hold'], state in ('unknown', 'timed_out'))
        self.assertEqual(device['reported'], {'indicator': 'amber'} if state == 'verified' else None)
        self.assertEqual(self.sim.count, int(seq >= 4))
        if self.demo:
            print(source, seq, state, 'desired', device['desired'], 'reported', device['reported'],
                  'outstanding', bool(device['outstanding']), 'hold', device['hold'], 'calls', self.sim.count)

    def dispatch(self, indicator='amber'):
        op = self.api(BASE, dict(action_id='create', expected_revision=1, device_id='sim-success',
                                incident_id=self.incident, capability='set_indicator', parameters=dict(indicator=indicator)))
        self.oid = op['operation_id']
        self.path = BASE+'/'+self.oid
        self.snapshot(1, 'proposed', 'POST/GET')
        for i, action in enumerate(('submit', 'authorize', 'dispatch'), 1):
            self.body = dict(action_id=action, expected_revision=i, action=action)
            self.receipt = self.api(self.path+'/actions', self.body)
            self.cid = self.receipt.get('command', {}).get('command_id')
            self.snapshot(i+1, self.receipt['state'], 'POST/GET')
        cmd = self.receipt['command']
        self.assertEqual(self.receipt['state'], 'dispatched')
        context = self.receipt['proposal']['context']
        self.assertEqual(context['mission']['mission_id'], self.scene.mid)
        if self.demo:
            print('mission/incident/evidence/command', *(v[-6:] for v in
                  (self.scene.mid, self.incident, context['evidence_id'], self.cid)))
        self.feedback = self.sim.feedback(cmd)
        self.ack, self.reading = Simulator().execute(cmd, self.server.devices.clock)
        return self.stream(4)

    def replay(self):
        self.assertEqual(self.api(self.path+'/actions', self.body), self.receipt)
        self.assertEqual(self.sim.count, 1)
        if self.demo:
            print('POST replay', self.receipt['revision'], self.receipt['state'], 'calls', self.sim.count)

    def test_live(self):
        with self.serve(), ThreadPoolExecutor(1) as pool:
            live = self.dispatch()
            self.feedback.acknowledge(self.ack)
            self.event(live, 5, 'acknowledged')
            self.snapshot(5, 'acknowledged', 'SSE/GET')
            second = self.stream(5)
            entered, release = Event(), Event()

            def verify(*args):
                entered.set()
                if not release.wait(8):
                    raise AssertionError('missing release')
                return IndicatorVerifier().verify(*args)

            self.server.devices.verifier.verify = verify
            result = pool.submit(self.feedback.readback, self.reading)
            try:
                self.assertTrue(entered.wait(4))
                for stream in (live, second):
                    self.event(stream, 6, 'readback_received')
                self.snapshot(6, 'readback_received', 'SSE/GET')
            finally:
                release.set()
            result.result(timeout=4)
            for stream in (live, second):
                self.event(stream, 7, 'verified')
            self.snapshot(7, 'verified', 'SSE/GET')
            self.replay()

    def test_recovery(self):
        with self.serve():
            live = self.dispatch('green')
            self.feedback.acknowledge(self.ack)
            self.event(live, 5, 'acknowledged')
            self.snapshot(5, 'acknowledged', 'SSE/GET')
        with self.serve():
            self.feedback.readback(self.reading)
            self.event(self.stream(5), 6, 'unknown')
            self.snapshot(6, 'unknown', 'restart SSE/GET')
            self.assertEqual(self.api(self.path)['acknowledgment'], self.ack)
            self.replay()
            self.snapshot(6, 'unknown')

    def test_sse_alone_expires_dispatch(self):
        with self.serve():
            live = self.dispatch()
            self.scene.now = self.receipt['command']['deadline']
            self.event(live, 5, 'timed_out')
            self.snapshot(5, 'timed_out')

    def test_failed_start_releases_owner(self):
        with patch('roadwatch_app.assembly.RobotGateway.start', side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.listener()
        with self.serve():
            self.assertEqual(len(self.api('/api/devices')['devices']), 6)


if __name__ == '__main__':
    if '--demo' in sys.argv:
        GatewayHTTP.demo = True
        sys.argv[1:] = ['GatewayHTTP.test_live', 'GatewayHTTP.test_recovery']
    unittest.main()
