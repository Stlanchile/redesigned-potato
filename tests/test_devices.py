"""Device operations use real SQLite transactions, synthetic images and a manual clock."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from http.client import HTTPConnection
import json
import socket
import sqlite3
import unittest
from unittest.mock import Mock, patch

from http_support import json_request, running
from mock_robot import JPEG
from roadwatch_app.transport import Handler
from roadwatch_config import load as settings_for
from roadwatch_devices.api import stream
from roadwatch_devices.service import Operations, Problem, later, load, save
from roadwatch_devices.simulation import ASSET, Simulator
from roadwatch_evaluation.missions import Scenario
from robot_gateway import RobotConfig
from server import RoadWatchServer


class Devices(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.s = Scenario(self.root, JPEG)
        self.path = self.root / 'devices.sqlite3'
        self.restart()
        self.incident = self.service.read(devices=True)['incident_id']

    def restart(self):
        if hasattr(self, 'service'):
            self.service.close()
        self.service = Operations(self.path, self.s.store, lambda: self.s.now)
        self.addCleanup(self.service.close)

    def propose(self, aid='create', device='sim-success', incident=None, revision=1, indicator='green'):
        return self.service.mutate(None, dict(action_id=aid, device_id=device,
            incident_id=incident or self.incident, expected_revision=revision,
            capability='set_indicator', parameters=dict(indicator=indicator)))

    def act(self, op, action, aid=None):
        oid = op['operation_id']
        return self.service.mutate(oid, dict(action=action, action_id=aid or oid+action,
                                             expected_revision=op['revision']))

    def approve(self, *args, **kwargs):
        return self.act(self.act(self.propose(*args, **kwargs), 'submit'), 'authorize')

    def device(self, key='sim-success'):
        return next(d for d in self.service.read(devices=True)['devices'] if d['device_id'] == key)

    def test_rejection_and_invalid_transitions(self):
        op = self.propose()
        for allowed in (['submit'], ['authorize', 'reject'], []):
            for action in {'submit', 'authorize', 'reject', 'revoke', 'dispatch'} - set(allowed):
                with self.assertRaisesRegex(Problem, 'invalid_transition'):
                    self.act(op, action, 'invalid-' + op['state'] + action)
            if allowed:
                op = self.act(op, allowed[-1])
        self.assertEqual(op['authorization']['decision'], 'rejected')
        self.assertEqual(self.device()['revision'], 1)

    def test_revoke_is_terminal_and_durable(self):
        op = self.approve()
        with self.assertRaisesRegex(Problem, 'revision_conflict'):
            self.act(dict(op, revision=2), 'revoke')
        receipt = self.act(op, 'revoke')
        self.restart()
        self.assertEqual(receipt, self.act(op, 'revoke'))
        self.assertEqual(receipt['authorization'], op['authorization'])
        event, = self.service.read(op['operation_id'], after=3)
        self.assertEqual((event['previous'], event['state'], event['actor'], event['action_id']),
                         ('authorized', 'revoked', op['authorization']['actor'], op['operation_id']+'revoke'))
        with self.assertRaisesRegex(Problem, 'action_conflict'):
            self.act(op, 'dispatch', event['action_id'])
        with self.assertRaisesRegex(Problem, 'invalid_transition'):
            self.act(receipt, 'dispatch')
        self.assertEqual(self.device()['revision'], 1)

    def test_dispatch_and_revoke_are_exclusive(self):
        op = self.approve()
        self.service.adapter = Mock(wraps=Simulator())
        def race(action):
            try:
                return self.act(op, action)['state']
            except Problem as exc:
                return exc.code
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(race, ['dispatch', 'revoke']))
        self.assertIn(results, [['dispatched', 'revision_conflict'], ['revision_conflict', 'revoked']])
        self.assertEqual(self.service.adapter.execute.call_count, int('dispatched' in results))

    def test_receipt_failure_rolls_back_intent(self):
        op = self.approve()
        self.service.adapter = Mock(wraps=Simulator())
        with self.service.transaction() as db:
            db.execute("CREATE TRIGGER abort BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'fault'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.act(op, 'dispatch')
        self.service.adapter.execute.assert_not_called()
        self.assertEqual(self.device()['revision'], 1)
        self.assertEqual(self.service.read(op['operation_id'])['state'], 'authorized')
        with self.service.transaction() as db:
            self.assertFalse(db.execute('SELECT * FROM commands').fetchall())

    def test_bad_adapter_data_is_private_and_holds_survive_restart(self):
        cases = [('ack', 'at', value) for value in (None, 'invalid', later(self.s.now, -1),
                 later(self.s.now, 1), self.s.now.replace('.000', ''), self.s.now.replace('02-01', '02-30'))]
        cases += [('reading', 'state', {'indicator': 'red'}), ('reading', 'observed_at', None),
                  ('reading', 'source', 'private'), ('reading', 'quality', [])]
        for i, (part, key, value) in enumerate(cases):
            with self.subTest(part=part, key=key, value=value):
                self.path = self.root / f'case{i}.sqlite3'
                self.restart()
                def execute(command, clock):
                    ack, reading = Simulator().execute(command, clock)
                    target = ack if part == 'ack' else reading
                    if value is None:
                        del target[key]
                    else:
                        target[key] = value
                    return ack, reading
                self.service.adapter = Mock(execute=execute)
                intent = self.act(self.approve(), 'dispatch')
                self.restart()
                detail = self.service.read(intent['operation_id'])
                self.assertEqual(detail['state'], 'unknown')
                self.assertNotIn('readback', detail)
                if part == 'ack':
                    self.assertNotIn('acknowledgment', detail)
                else:
                    self.assertIsNone(detail['verification']['observed'])
                    self.assertIsNone(detail['verification']['readback'])
                self.assertTrue(self.device()['hold'])
                self.assertIsNone(self.device()['reported'])
                with self.service.transaction() as db:
                    raw = load(db, 'observations', intent['command']['command_id'])
                    self.assertEqual(raw[part].get(key), value)

    def test_expiration_at_all_stages_and_short_deadline(self):
        first = self.propose()
        second = self.act(self.propose('second'), 'submit')
        third = self.approve('third')
        last = self.approve('last', 'sim-timeout')
        self.s.now = later(self.s.now, 297)
        intent = self.act(last, 'dispatch')
        self.assertEqual(intent['command']['deadline'], last['authorization']['expires_at'])
        self.s.now = later(self.s.now, 3)
        with self.assertRaises(Problem):
            self.act(third, 'dispatch')
        for op in (first, second, third):
            self.assertEqual(self.service.read(op['operation_id'])['state'], 'expired')
        self.assertEqual(self.service.read(last['operation_id'])['state'], 'timed_out')
        self.restart()
        self.assertTrue(self.device('sim-timeout')['hold'])
        self.assertFalse(self.device()['hold'])

    def test_racing_incidents_and_exact_retries(self):
        store = self.s.store
        photo = store.capture(self.s.config, self.s.capture())
        other, _ = store.report(photo['evidence_id'], dict(inspection_point_id=ASSET, category='other',
                                description='test', risk_level='low'))
        a, b = self.approve(), self.approve('second', incident=other['id'])
        def dispatch(op):
            try:
                return self.act(op, 'dispatch')
            except Problem as exc:
                self.assertEqual(exc.code, 'device_conflict')
        with ThreadPoolExecutor(8) as pool:
            results = list(pool.map(dispatch, [a,b]*4))
        receipts = list(filter(None, results))
        self.assertEqual(receipts, [receipts[0]]*4)
        with self.service.transaction() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM commands').fetchone()[0], 1)
        self.assertEqual(self.device()['revision'], 3)

    def test_interrupted_intent_is_not_resent(self):
        op = self.approve()
        self.service.adapter = Mock()
        def interrupt(command, clock):
            with self.service.transaction() as db:
                self.assertEqual(load(db, 'commands', command['command_id']), command)
                receipt, = db.execute('SELECT response FROM receipts WHERE id=?',
                                      (op['operation_id']+'dispatch',)).fetchone()
                self.assertEqual(json.loads(receipt)['command'], command)
            raise KeyboardInterrupt
        self.service.adapter.execute.side_effect = interrupt
        with self.assertRaises(KeyboardInterrupt):
            self.act(op, 'dispatch')
        self.restart()
        self.service.adapter = Mock()
        receipt = self.act(op, 'dispatch')
        self.service.adapter.execute.assert_not_called()
        self.assertEqual(receipt['state'], 'dispatched')
        oid = op['operation_id']
        events = self.service.read(oid, after=3)
        self.assertEqual([e['state'] for e in events], ['dispatched','unknown'])
        self.restart()
        self.assertEqual(self.service.read(oid, after=3), events)
        self.assertTrue(self.device()['hold'])
        with self.assertRaisesRegex(Problem, 'device_conflict'):
            self.propose('again', revision=3)

    def test_managed_observation_superseded_after_approval(self):
        self.s.start(ASSET)
        event = self.s.abnormal(ASSET)
        op = self.approve(incident=event['event_id'])
        self.s.observe(ASSET, None, supersedes=event['observation_id'])
        with self.assertRaisesRegex(Problem, 'invalid_evidence'):
            self.act(op, 'dispatch')
        self.assertEqual(self.device()['revision'], 1)

    def test_wrong_target_source_and_altered_original(self):
        for key, source in [('P04', 'mock'), ('P04-CAB', 'mock'), (ASSET, 'robot')]:
            store = self.s.store
            photo = store.capture(RobotConfig(source=source), self.s.capture())
            event, _ = store.report(photo['evidence_id'], dict(inspection_point_id=key, category='other',
                                    description='test', risk_level='low'))
            with self.assertRaisesRegex(Problem, 'invalid_evidence'):
                self.propose(incident=event['id'])
        op = self.approve()
        record = store.incident_record(self.incident)
        store._path(record['file_path']).write_bytes(b'changed')
        with self.assertRaisesRegex(Problem, 'invalid_evidence'):
            self.act(op, 'dispatch')

    def test_registration_approval_and_availability_fences(self):
        op = self.approve()
        for changes in [dict(available=False), dict(registration_revision=2), dict(outstanding='another')]:
            with self.service.transaction() as db:
                d = load(db, 'devices', 'sim-success')
                save(db, 'devices', 'sim-success', d | changes)
            with self.assertRaisesRegex(Problem, 'device_conflict'):
                self.act(op, 'dispatch')
            with self.service.transaction() as db:
                save(db, 'devices', 'sim-success', d)
        with self.service.transaction() as db:
            other = load(db, 'operations', op['operation_id'])
            other['proposal']['parameters']['indicator'] = 'off'
            save(db, 'operations', op['operation_id'], other)
        with self.assertRaisesRegex(Problem, 'scope_conflict'):
            self.act(op, 'dispatch')

    def test_readback_correlation_and_freshness(self):
        for key, value in [('observed_at', later(self.s.now,-1)), ('command_id','other'),
                           ('quality','poor'), ('device_id','different'), ('source','other')]:
            with self.subTest(key=key):
                self.path = self.root / (key+'.sqlite3')
                self.restart()
                def execute(command, clock):
                    ack, reading = Simulator().execute(command, clock)
                    return ack, reading | {key:value}
                self.service.adapter = Mock(execute=execute)
                op = self.approve()
                self.act(op, 'dispatch')
                detail = self.service.read(op['operation_id'])
                self.assertEqual(detail['verification']['result'], 'unknown')
                self.assertIsNone(self.device()['reported'])
                self.assertTrue(self.device()['hold'])

    def listener(self):
        settings = settings_for(self.root, {}, {'security.mode': 'session', 'security.session_secret': 'x'*32,
                                                'security.login_password': 'y'*20})
        server = self.enterContext(running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), settings=settings)))
        server.devices = self.service
        token = server.sessions.issue()
        return server, {'Cookie': 'rw_session='+token, 'Origin': f'https://127.0.0.1:{server.server_port}'}

    def test_fragmented_dispatch_requires_entire_declared_body(self):
        op = self.approve()
        server, headers = self.listener()
        path = '/api/device-operations/'+op['operation_id']+'/actions'
        body = b'{"action_id":"wire","action":"dispatch","expected_revision":3.0}'
        for extra, expected in [(5, 400), (0, 200)]:
            conn = HTTPConnection('127.0.0.1', server.server_port, timeout=3)
            self.addCleanup(conn.close)
            conn.request('POST', path, body[:10], headers | {'Content-Type': 'application/json',
                                                            'Content-Length': str(len(body)+extra)})
            conn.send(body[10:])
            conn.sock.shutdown(socket.SHUT_WR)
            with conn.getresponse() as response:
                self.assertEqual(response.status, expected)
                data = json.loads(response.read())
            if extra:
                self.assertEqual(self.service.read(op['operation_id'])['state'], 'authorized')
                self.assertEqual(self.device()['revision'], 1)
            else:
                self.assertEqual(data, self.act(op, 'dispatch', 'wire'))

    def test_rejection_deadline_and_disconnect(self):
        handler = Mock(headers={'Content-Length': '100'})
        handler.rfile.read1.return_value = b'fragment'
        with patch('roadwatch_app.transport.time.monotonic', side_effect=[0, .01, .11]):
            Handler.reject_write(handler, 415, {'error': 'media_type'})
        handler.rfile.read1.assert_called_once_with(100)
        self.assertAlmostEqual(handler.connection.settimeout.call_args.args[0], .09)
        handler.send_json.side_effect = BrokenPipeError
        Handler.reject_write(handler)
        handler.rfile.read1.assert_called_once()
        handler.end_headers.side_effect = ConnectionResetError
        stream(handler, self.service, self.propose()['operation_id'], 0)
        handler.send_response.assert_called_once_with(200)
        handler.connection.settimeout.assert_called_with(12)

    def test_stream_progress_reconnect_and_session_expiry(self):
        server, headers = self.listener()
        op = self.propose()
        path = '/api/device-operations/'+op['operation_id']+'/stream?after=0'
        def connect(extra):
            conn = HTTPConnection('127.0.0.1', server.server_port, timeout=3)
            self.addCleanup(conn.close)
            conn.request('GET', path, headers=headers | extra)
            response = self.enterContext(conn.getresponse())
            self.assertEqual(response.status, 200)
            return response

        def event(response):
            while line := response.readline():
                if line.startswith(b'data: '):
                    return json.loads(line[6:])
            self.fail('stream ended early')

        live = connect({})
        self.assertEqual(event(live)['state'], 'proposed')
        self.act(op, 'submit')
        self.assertEqual(event(live)['sequence'], 2)
        replay = connect({'Last-Event-ID': '1'})
        self.assertEqual(event(replay)['state'], 'pending_authorization')
        with server.sessions.lock:
            server.sessions.entries.clear()
        for response in (live, replay):
            self.assertNotIn(b'data:', response.read())

    def test_listener_restrictions_and_default(self):
        settings = self.s.settings
        with self.assertRaisesRegex(ValueError,'loopback development'):
            RoadWatchServer(('0.0.0.0',0), RobotConfig(), settings=settings, simulate_devices=True)
        with running(RoadWatchServer(('127.0.0.1',0), RobotConfig(), settings=settings)) as server:
            self.assertIsNone(server.devices)
            self.assertIn(json_request(server,'GET','/api/devices')[0], (403,404))
        settings.profile = 'production'
        with self.assertRaisesRegex(ValueError,'loopback development'):
            RoadWatchServer(('127.0.0.1',0), RobotConfig(), settings=settings, simulate_devices=True)
