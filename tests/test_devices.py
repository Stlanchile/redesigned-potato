"""Device operations use real SQLite transactions, synthetic images and a manual clock."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from http_support import json_request, running
from mock_robot import JPEG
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
        self.service = Operations(self.path, self.s.store, lambda: self.s.now)

    def propose(self, aid='create', device='sim-success', incident=None, revision=1):
        return self.service.mutate(None, dict(action_id=aid, device_id=device,
            incident_id=incident or self.incident, expected_revision=revision,
            capability='set_indicator', parameters=dict(indicator='green')))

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
            for action in {'submit', 'authorize', 'reject', 'dispatch'} - set(allowed):
                with self.assertRaisesRegex(Problem, 'invalid_transition'):
                    self.act(op, action, 'invalid-' + op['state'] + action)
            if allowed:
                op = self.act(op, allowed[-1])
        self.assertEqual(op['authorization']['decision'], 'rejected')
        self.assertEqual(self.device()['revision'], 1)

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
        self.service.adapter.execute.side_effect = KeyboardInterrupt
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
