"""Offline RoadWatch regression checks for the V0.10.0 mission/device boundary.

Run from a RoadWatch checkout with this file in tests/:
python -m unittest discover -s tests -p test_mission_device_flow.py -v

Uses synthetic fixtures and per-test SQLite files. No server, models or hardware.
The conflict check covers sensor classification only, not orchestration policy.
"""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from evidence_store import EvidenceStore
from incident_agents.contracts import EvidenceQuery
from roadwatch_config import load
from roadwatch_devices.service import Operations, Problem, later
from roadwatch_devices.simulation import Simulator
from roadwatch_missions.service import Missions
from roadwatch_sensors import SensorService
from roadwatch_sensors.fixture import fixture
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, START
from robot_gateway import Capture, RobotConfig


class MissionDeviceFlow(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.now = later(PHOTO_TIME, 0)
        image = Path(__file__).resolve().parents[1] / 'roadwatch_evaluation/fixtures/grate.jpg'
        camera = SimpleNamespace(
            config=RobotConfig(source='mock'),
            capture=lambda: Capture('image/jpeg', image.read_bytes(), self.now,
                                    self.now, '/synthetic', self.now),
        )
        self.evidence = EvidenceStore(root / 'evidence')
        settings = load(root, {}, {'storage.swarm_dir': 'swarm'})
        self.missions = Missions(self.evidence, settings, camera, clock=lambda: self.now)
        self.sensors = SensorService(self.evidence, None)
        self.path = root / 'devices.sqlite3'
        self.adapter = Mock(wraps=Simulator())
        self.restart()

    def restart(self):
        if hasattr(self, 'ops'):
            self.ops.close()
        self.ops = Operations(self.path, self.evidence, lambda: self.now, adapter=self.adapter)
        self.addCleanup(self.ops.close)

    def send(self, route, **fields):
        result = self.missions.mutate(route, self.mid, dict(
            action_id=uuid4().hex, expected_revision=self.revision, **fields))
        self.mid, self.revision = result['mission_id'], result['revision']
        return result

    def report(self, point='P04-SENSOR', conflict=False, sensors=False):
        self.mid, self.revision = None, 0
        self.send('create', mode='exercise', title='Synthetic inspection',
                  targets=[dict(target_id=point, requirement='Check signal')])
        self.send('actions', action='activate')
        photo = self.send('captures', target_id=point)
        obs = self.send('observations', target_id=point, observed_at=self.now,
                        note='Synthetic observation', result='abnormal', category='other',
                        evidence_ids=[photo['evidence_id']])
        report = self.send('incidents', observation_id=obs['observation_id'],
                           evidence_id=photo['evidence_id'], risk_level='medium')
        self.incident = report['event_id']
        self.record = self.evidence.incident_record(self.incident)
        self.assertEqual(self.record['mission_id'], self.mid)
        self.assertEqual(self.record['evidence_id'], photo['evidence_id'])
        self.assertEqual(self.record['sha256'], photo['sha256'])
        if not (sensors or conflict):
            return
        batch = fixture(binding_for(self.record))
        if conflict:
            second = next(r for r in batch['observations'] if r['observation_id'] == 'SN-A2')
            second['value'] = 'clear'
        raw = json.dumps(batch).encode()
        digest, created = self.sensors.import_bytes(raw)
        self.assertTrue(created)
        self.assertEqual(self.sensors.import_bytes(raw), (digest, False))
        pin = self.sensors.pin(self.record)
        self.assertEqual(pin['digest'], digest)
        self.state = dict(fixture=True, sensor_pin=pin, robot_id=self.record['robot_id'],
                          incident_id=self.incident, evidence_id=photo['evidence_id'],
                          location=point, messages=[], limits=dict(evidence_items=18))

    def query(self, source, question):
        return self.sensors.query(self.state, EvidenceQuery(
            source=source, location=self.state['location'], start=START,
            end=PHOTO_TIME, question=question))

    def device(self, key):
        discovery = self.ops.read(devices=True)
        self.assertNotEqual(discovery['incident_id'], self.incident)
        return next(row for row in discovery['devices'] if row['device_id'] == key)

    def propose(self, key):
        device = self.device(key)
        return self.ops.mutate(None, dict(action_id=uuid4().hex, device_id=key,
                               expected_revision=device['revision'], incident_id=self.incident,
                               capability='set_indicator', parameters={'indicator': 'amber'}))

    def dispatch(self, key):
        op = self.propose(key)
        oid = op['operation_id']
        for action in ('submit', 'authorize', 'dispatch'):
            body = dict(action_id=uuid4().hex, action=action, expected_revision=op['revision'])
            op = self.ops.mutate(oid, body)
        self.assertEqual(op['state'], 'dispatched')
        self.assertEqual(self.ops.mutate(oid, body), op)
        self.assertEqual(self.adapter.execute.call_count, 1)
        return op, body

    def test_reported_event_is_preserved_through_verification(self):
        self.report(sensors=True)
        temperature = self.query('environment', 'temperature@P04-SENSOR')
        self.assertEqual(temperature.outcome, 'success')
        self.assertEqual([r.id for r in temperature.readings], ['SN-T1'])
        alarms = self.query('electricity', 'alarm@P04-CAB')
        self.assertEqual(alarms.outcome, 'success')
        self.assertTrue(any(c['kind'] == 'corroborated' and
                            set(c['evidence_refs']) == {'SN-A1', 'SN-A2'}
                            for c in alarms.data['comparisons']))
        with self.assertRaisesRegex(Problem, 'assessment_blocked'):
            self.propose('sim-success')
        self.report()
        receipt, body = self.dispatch('sim-success')
        self.restart()
        self.assertEqual(self.ops.mutate(receipt['operation_id'], body), receipt)
        self.assertEqual(self.adapter.execute.call_count, 1)
        detail = self.ops.read(receipt['operation_id'])
        self.assertEqual(detail['state'], 'verified')
        context = detail['proposal']['context']
        self.assertEqual(context['mission']['mission_id'], self.mid)
        self.assertEqual(context['evidence_id'], self.record['evidence_id'])
        self.assertEqual(context['sha256'], self.record['sha256'])
        self.assertEqual({e['incident_id'] for e in detail['events']}, {self.incident})
        self.assertEqual(detail['readback']['command_id'], receipt['command']['command_id'])
        mission = self.missions.read(self.mid)
        self.assertEqual(mission['status'], 'active')
        self.assertEqual(mission['hazard_verification'], 'unverified')

    def test_disagreeing_meters_are_reported_as_conflict(self):
        self.report(conflict=True)
        alarms = self.query('electricity', 'alarm@P04-CAB')
        self.assertEqual(alarms.outcome, 'conflict')
        self.assertTrue(any(c['kind'] == 'conflict' and
                            set(c['evidence_refs']) == {'SN-A1', 'SN-A2'}
                            for c in alarms.data['comparisons']))

    def test_wrong_asset_never_falls_back_to_seed_event(self):
        for point in ('P04', 'P04-CAB'):
            with self.subTest(point=point):
                self.report(point)
                with self.assertRaises(Problem) as denied:
                    self.propose('sim-success')
                self.assertEqual((denied.exception.status, denied.exception.code),
                                 (409, 'invalid_evidence'))
                self.assertEqual(self.ops.read()['operations'], [])
                self.adapter.execute.assert_not_called()

    def test_timeout_holds_only_one_indicator_after_restart(self):
        self.report()
        receipt, body = self.dispatch('sim-timeout')
        oid = receipt['operation_id']
        self.assertEqual(self.ops.read(oid)['state'], 'acknowledged')
        self.now = later(self.now, 31)
        self.assertEqual(self.ops.read(oid)['state'], 'timed_out')
        self.restart()
        self.assertTrue(self.device('sim-timeout')['hold'])
        self.assertFalse(self.device('sim-success')['hold'])
        self.assertEqual(self.ops.mutate(oid, body), receipt)
        self.assertEqual(self.ops.read(oid)['state'], 'timed_out')
        self.assertEqual(self.adapter.execute.call_count, 1)

    def test_mismatch_retains_both_requested_and_observed_state(self):
        self.report()
        receipt, _ = self.dispatch('sim-mismatch')
        detail = self.ops.read(receipt['operation_id'])
        self.assertEqual(detail['state'], 'verification_failed')
        self.assertEqual(detail['verification']['expected'], {'indicator': 'amber'})
        self.assertEqual(detail['verification']['observed'], detail['readback']['state'])
        self.assertNotEqual(detail['verification']['observed'], detail['verification']['expected'])

    def test_device_refusal_is_terminal_and_has_no_readback(self):
        self.report()
        receipt, _ = self.dispatch('sim-refusal')
        detail = self.ops.read(receipt['operation_id'])
        self.assertEqual(detail['state'], 'failed')
        self.assertFalse(detail['acknowledgment']['accepted'])
        self.assertNotIn('readback', detail)
        self.assertIsNone(self.device('sim-refusal')['reported'])

    def test_ambiguous_delivery_is_not_repeated(self):
        self.report()
        receipt, body = self.dispatch('sim-ambiguous')
        oid = receipt['operation_id']
        self.assertEqual(self.ops.read(oid)['state'], 'unknown')
        self.restart()
        self.assertEqual(self.ops.mutate(oid, body), receipt)
        self.assertTrue(self.device('sim-ambiguous')['hold'])
        self.assertEqual(self.ops.read(oid)['state'], 'unknown')
        self.assertEqual(self.adapter.execute.call_count, 1)

    def test_unavailable_indicator_rejects_proposal(self):
        self.report()
        with self.assertRaises(Problem) as denied:
            self.propose('sim-unavailable')
        self.assertEqual((denied.exception.status, denied.exception.code), (409, 'device_conflict'))
        self.assertEqual(self.ops.read(incident_id=self.incident)['operations'], [])
        self.adapter.execute.assert_not_called()


class WorkOrderIsolation(unittest.TestCase):
    def test_same_incident_independent_approval(self):
        self.independent_approval(False)

    def test_review_cannot_accept_work_order(self):
        self.independent_approval(True)

    def independent_approval(self, mismatch):
        from mock_robot import JPEG
        from test_missions import history_model
        from test_swarm_runtime import runtime, wait
        from roadwatch_evaluation.missions import Scenario
        from roadwatch_devices.simulation import ASSET, ControlledSimulator

        root = Path(self.enterContext(TemporaryDirectory()))
        scene = Scenario(root, JPEG)
        scene.start(ASSET)
        incident = scene.abnormal(ASSET)['event_id']
        rt = runtime(root, history_model)
        self.addCleanup(rt.close)
        rt.rag().seed()
        rt.rag().build_index()
        sid = rt.create_session(incident)
        pending = wait(rt, sid, 'waiting_human')['pending_action']
        rt.resume_session(sid, dict(action_id='approve', action='approve', note='已核验', evidence_refs=[],
                          **{k: pending[k] for k in ('work_order_id', 'interrupt_id', 'expected_version')}))
        before = wait(rt, sid, 'waiting_human')
        self.assertEqual(before['work_order']['status'], 'approved')
        mission = scene.service.read(scene.mid)
        sim = ControlledSimulator()
        ops = Operations(root/'devices.sqlite3', scene.store, lambda: scene.now, delayed=sim)
        self.addCleanup(ops.close)
        op = ops.mutate(None, dict(action_id='new', incident_id=incident, device_id='sim-success',
                        expected_revision=1, capability='set_indicator', parameters=dict(indicator='amber')))
        oid = op['operation_id']
        with self.assertRaisesRegex(Problem, 'invalid_transition'):
            ops.mutate(oid, dict(action_id='skip', action='dispatch', expected_revision=1))
        for i, action in enumerate(('submit', 'authorize', 'dispatch'), 1):
            op = ops.mutate(oid, dict(action_id=action, action=action, expected_revision=i))
        f = sim.feedback(op['command'])
        ack, reading = Simulator().execute(op['command'], ops.clock)
        f.acknowledge(ack)
        if mismatch:
            reading['state']['indicator'] = 'green'
        f.readback(reading)
        self.assertEqual(ops.read(oid)['state'], 'verification_failed' if mismatch else 'verified')
        if mismatch:
            event = scene.store.incident_record(incident)
            ops.review(oid, dict(action_id='review', expected_revision=7, opinion='consistent',
                                 command_id=op['command']['command_id'], note='同意'))
            self.assertEqual(scene.store.incident_record(incident), event)
            self.assertEqual(sim.count, 1)
        after = rt.get_session(sid)
        for key in ('work_order', 'pending_action'):
            self.assertEqual(after[key], before[key])
        self.assertEqual(scene.service.read(scene.mid), mission)
        self.assertEqual((mission['status'], mission['hazard_verification']), ('active', 'unverified'))
