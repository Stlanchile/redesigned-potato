import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from agent_runtime.graph import initial_state
from agent_runtime.runtime import limits
from http_support import json_request, running
from mock_robot import JPEG
from roadwatch_config import load
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, fixture
from robot_gateway import Capture, RobotConfig, utc_now
from server import RoadWatchServer
from test_incident_agents import model_output
from test_swarm_runtime import META, runtime, wait


class SpatialRuntime(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / 'recording.json'
        self.inputs = []
        self.rt = self.open_runtime()
        self.addCleanup(lambda: self.rt.close())
        now = utc_now()
        photo = self.rt.evidence.capture(RobotConfig(source='mock'),
            Capture('image/jpeg', JPEG, now, now, '/synthetic', PHOTO_TIME))
        self.ref = photo['evidence_id']
        self.event, _ = self.rt.evidence.report(self.ref, dict(META, mission_id='M', inspection_point_id='P04-CAB'))
        self.record = self.rt.evidence.get(self.ref)
        self.raw = fixture(binding_for(self.record))
        self.path.write_text(json.dumps(self.raw))
        self.initial = initial_state('session', self.record, limits())

    def open_runtime(self):
        def model(agent, state):
            def respond(_, inputs, *args):
                self.inputs.append(inputs)
                requests = inputs['previous_evidence_requests']
                if len(requests) < 2:
                    op = ('inspection.context', 'spatial.snapshot')[len(requests)]
                    return model_output('evidence_request', {'operation': op})
                return model_output('no_action', dict(severity='low', gaps=[], evidence_refs=[state['evidence_id']]))
            return respond
        return runtime(self.root, model, overrides={'spatial.dataset_path': str(self.path)})

    def test_scope_and_missing_export(self):
        service = self.rt.spatial
        for key in binding_for(self.record):
            self.assertIsNone(service.pin(dict(self.record, **{key: 'other'})))
        self.assertIsNone(service.pin(dict(self.record, source_type='real_robot')))
        self.assertIsNone(service.snapshot(self.initial))
        self.path.write_text('{')
        self.assertIsNone(service.pin(self.record))
        sid = self.rt.create_session(self.event['id'])
        session = wait(self.rt, sid, 'needs_review')
        self.assertIn('空间核查', session['pending_action']['reason'])
        self.assertIsNone(session['work_order'])

    def test_corrupt_photo_loses_marker_and_original_verification_still_fails(self):
        service = self.rt.spatial
        self.initial['spatial_pin'] = service.pin(self.record)
        (self.rt.evidence.root / self.record['file_path']).write_bytes(b'changed')
        self.assertEqual(service.snapshot(self.initial)['associated_evidence'], [])
        with self.assertRaises(OSError):
            self.rt.observations(self.initial)

    def test_discovery_and_budgets(self):
        self.initial['spatial_pin'] = self.rt.spatial.pin(self.record)
        with patch('roadwatch_spatial.recording', side_effect=AssertionError('discovery I/O')):
            catalog = {c['tool']: c for c in self.rt.registry.discover('analysis', self.initial)}
        self.assertEqual(sum(cap.adapter is not None for cap in self.rt.registry.catalog.values()), 10)
        self.assertFalse(catalog['mission.history']['available'])
        self.assertEqual(catalog['mission.history']['arguments'], {'operation': 'mission.history'})
        self.assertEqual(catalog['spatial.snapshot']['arguments'], {'operation': 'spatial.snapshot'})
        self.assertTrue(catalog['spatial.snapshot']['available'])
        sid = self.rt.create_session(self.event['id'])
        wait(self.rt, sid, 'needs_review')
        prior, after = (i['remaining_budgets'] for i in self.inputs[-2:])
        for budget in ('evidence', 'tools'):
            self.assertEqual(prior[budget]-1, after[budget])

    def test_restart_and_invalidation(self):
        sid = self.rt.create_session(self.event['id'])
        session = wait(self.rt, sid, 'needs_review')
        self.assertEqual(self.rt.create_session(self.event['id']), sid)
        events = self.rt.events(sid, 0)
        done = [e['payload'] for e in events if e['type'] == 'tool.completed']
        self.assertEqual(done[0]['data']['spatial_refs'], [self.ref])
        self.assertEqual(done[1]['data']['semantic']['section_id'], 'SEC-P04')
        self.assertEqual(done[2]['data']['associated_evidence'][0]['evidence_id'], self.ref)
        self.assertEqual(done[2]['data']['localization']['status'], 'available')
        self.assertIn('record_review', session['pending_action']['actions'])
        self.assertNotIn('approve', session['pending_action']['actions'])
        with self.rt.db() as db:
            state = json.loads(self.rt.row(db, sid)['initial'])
        snapshot = self.rt.graph.get_state({'configurable': {'thread_id': sid}})
        public = json.dumps([events, self.inputs, snapshot.values])
        for raw in ('transforms', 'covariance', str(self.path), '"samples": [', '"points": ['):
            self.assertNotIn(raw, public)
        self.rt.close()
        self.rt = self.open_runtime()
        self.assertEqual(self.rt.evidence.get(self.ref), self.record)
        self.assertEqual(self.rt.evidence.read_image(self.ref)[1], JPEG)
        self.assertEqual(self.rt.spatial.snapshot(state), done[2]['data'])
        self.assertEqual(self.rt.events(sid, 0), events)
        self.path.write_text(json.dumps(self.raw) + ' ')
        self.assertIsNone(self.rt.spatial.snapshot(state))
        self.path.unlink()
        self.assertIsNone(self.rt.spatial.snapshot(state))
        self.assertEqual(self.rt.create_session(self.event['id']), sid)

    def test_committed_spatial_result_reused_on_retry(self):
        original = self.rt.run

        def interrupt(node, state, fn):
            result = original(node, state, fn)
            if node == 'sense' and state['messages'][-1]['payload'].get('operation') == 'spatial.snapshot':
                raise RuntimeError('after business commit')
            return result

        with patch.object(self.rt, 'run', interrupt):
            sid = self.rt.create_session(self.event['id'])
            wait(self.rt, sid, 'failed')
        self.path.unlink()
        self.rt.control(sid, 'retry')
        wait(self.rt, sid, 'needs_review')
        self.assertEqual(self.inputs[-1]['operational_results'][-1]['outcome'], 'success')
        self.assertEqual([e['type'] for e in self.rt.events(sid, 0) if e['payload'].get('tool') == 'spatial.snapshot'],
                         ['tool.started', 'tool.completed'])
        self.rt.control(sid, 'cancel')
        self.assertEqual(self.rt.get_session(sid)['status'], 'cancelled')

    def test_scoped_api(self):
        token = 'local-test-only-operator-token'
        settings = load(self.root, {}, {'security.operator_token': token})
        server = RoadWatchServer(('127.0.0.1', 0), RobotConfig(), self.root/'evidence', settings=settings)
        server.swarm = self.rt
        sid = self.rt.create_session(self.event['id'])
        wait(self.rt, sid, 'needs_review')
        with running(server):
            public = '/api/spatial/replay'
            live = f'/api/swarm/sessions/{sid}/spatial'
            auth = {'Authorization': 'Bearer ' + token}
            for suffix in ('', '/grid'):
                self.assertEqual(json_request(server, 'GET', live+suffix)[0], 403)
                self.assertEqual(json_request(server, 'GET', live+suffix+'?map=bad', **auth)[0], 400)
            for base, headers in ((public, {}), (live, auth)):
                status, view = json_request(server, 'GET', base, **headers)
                self.assertEqual(status, 200)
                self.assertEqual(view['source'], 'demo' if base == public else 'simulation')
                self.assertEqual(view['associated_evidence'][0]['evidence_id'],
                                 'SIM-OBS-01' if base == public else self.ref)
                status, data = json_request(server, 'GET', base+'/grid', **headers)
                self.assertEqual((status, len(data), data[0]), (200, 160*68, 255))
                self.assertNotIn('data', view['grid'])
            self.path.unlink()
            self.assertEqual(json_request(server, 'GET', live, **auth), (200, {'available': False}))
            self.assertEqual(json_request(server, 'GET', live+'/grid', **auth)[0], 404)
