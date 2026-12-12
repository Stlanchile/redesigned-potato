import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from agent_runtime.graph import initial_state
from agent_runtime.provider import Multimodal, ModelError
from agent_runtime.runtime import Conflict, Runtime, limits
from agent_runtime.tools import Context, Request
from incident_agents.contracts import Message
from roadwatch_config import load
from roadwatch_evaluation.__main__ import selected_suites
from roadwatch_evaluation.common import OfflineEmbedder, dataset
from roadwatch_evaluation.sensors import incident, request, run_case, stopped
from roadwatch_rag import RagStore
from roadwatch_sensors import SensorService
from roadwatch_sensors.fixture import PHOTO_TIME, fixture, reading, source
from roadwatch_spatial.dataset import binding_for
from robot_gateway import Capture, RobotConfig, utc_now
from test_incident_agents import model_output
from mock_robot import JPEG


class SensorRuntime(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.evidence, self.record, self.raw = incident(self.root)
        self.event = self.record['event_id']
        self.rag = RagStore(self.root / 'knowledge.db', OfflineEmbedder(), 0)
        self.rag.seed()
        self.rag.build_index()
        self.seen = []
        self.questions = ['alarm']
        self.rt = None
        self.addCleanup(self.close)

    def close(self):
        if self.rt:
            self.rt.close()
            self.rt = None

    def model(self, name, state):
        def choose(_, inputs, schema, images):
            self.seen.append(inputs)
            if name == 'summarize':
                return dict(overview='演练已验收', lesson=dict(title='复核', body='记录测量源', evidence_refs=['SN-A2']))
            n = len(inputs['previous_evidence_requests'])
            if n < len(self.questions):
                item = self.questions[n]
                return model_output('evidence_request', item if isinstance(item, dict)
                                    else request(inputs['location'], selector=item))
            if not inputs['knowledge']:
                return model_output('knowledge_request', dict(query='配电'))
            return model_output('plan', dict(severity='low', gaps=[], findings=['现场复核模拟告警'],
                evidence_refs=[o['id'] for o in inputs['observations']],
                knowledge_refs=[inputs['knowledge'][0]['id']],
                steps=[dict(id='verify', action='检查', owner_role='值班席', completion_check='照片')]))
        return choose

    def start(self, *, batch=True, **overrides):
        self.close()
        settings = load(self.root, {}, {'sensors.enabled': True, **overrides})
        self.rt = Runtime(self.root / 'runtime', self.evidence, lambda: self.rag, self.model,
                          settings=settings, local_embedding=True)
        if batch:
            self.rt.sensors.import_bytes(json.dumps(self.raw).encode())
        self.sid = self.rt.create_session(self.event)
        return stopped(self.rt, self.sid)

    def submit(self, action, refs=None):
        pending = self.rt.get_session(self.sid)['pending_action']
        body = dict(action_id=action, action=action, note='核验', evidence_refs=refs or [],
                    **{k: pending[k] for k in ('interrupt_id', 'expected_version', 'work_order_id') if k in pending})
        self.rt.resume_session(self.sid, body)
        self.rt.resume_session(self.sid, body)
        return stopped(self.rt, self.sid)

    def test_durable_references_work_order_and_photographic_acceptance(self):
        self.assertEqual(self.start()['status'], 'waiting_human')
        first, followup = self.seen[:2]
        self.assertIn('alarm_unchecked', [g['kind'] for g in first['sensor_fusion']['gaps']])
        self.assertEqual(first['remaining_budgets']['sensor_items'] - followup['remaining_budgets']['sensor_items'], 3)
        self.assertIn('SN-A1', {o['id'] for o in followup['observations']})
        events = self.rt.events(self.sid, 0)
        self.assertTrue(all(e['schema_version'] == 1 for e in events))
        self.assertNotIn('file_path', json.dumps([self.seen, events]))
        self.assertNotIn('sim-1', json.dumps([self.seen, events]))
        self.assertNotIn('original', json.dumps(self.seen))
        self.assertEqual(self.submit('approve')['work_order']['status'], 'approved')
        self.submit('acknowledge')
        with self.assertRaises(ValueError):
            self.submit('feedback', ['SN-A1'])
        now = utc_now()
        photo = self.evidence.capture(RobotConfig(source='mock'), Capture('image/jpeg', JPEG, now, now, '/mock'))
        ref = photo['evidence_id']
        self.evidence.annotate(ref, dict(inspection_point_id='P04-CAB', mission_id='M'))
        self.assertEqual(self.submit('feedback', [ref])['work_order']['status'], 'awaiting_acceptance')
        self.assertEqual(self.submit('accept')['status'], 'completed')
        report = self.rt.records(self.sid, 'report')
        self.assertEqual(report['sensor_refs'], ['SN-A0', 'SN-A1', 'SN-A2'])
        self.assertEqual(report['sensor_fusion'], self.seen[-1]['sensor_fusion'])
        self.assertIn('synthetic', report['report_markdown'])
        self.assertEqual(report['lesson_candidate']['evidence_refs'], ['SN-A2'])
        self.assertEqual([e['type'] for e in self.rt.events(self.sid, 0)].count('report.created'), 1)

    def test_targeted_followup_keeps_observations_immutable_and_charges_unique_ids(self):
        self.questions = ['alarm', 'alarm@P04-CAB', 'current']
        self.assertEqual(self.start(**{'langgraph.max_evidence_items': 8})['status'], 'waiting_human')
        self.assertEqual([i['remaining_budgets']['sensor_items'] for i in self.seen], [6, 3, 3, 0, 0])
        self.assertEqual(len(self.seen[-1]['observations']), 7)
        self.assertEqual(len(self.seen[-1]['sensor_fusion']['facts']), 6)
        self.assertEqual(self.seen[1]['observations'], self.seen[2]['observations'])

    def test_projection_truncation_blocks_approval(self):
        result = self.start(**{'langgraph.max_evidence_items': 4})
        self.assertEqual(result['status'], 'needs_review')
        self.assertIsNone(result['work_order'])
        self.assertIn({'kind':'item_limit', 'tool':'sensor.electricity'}, self.seen[-1]['sensor_fusion']['gaps'])
        self.assertEqual(len(self.seen[-1]['observations']), 3)

    def test_skipped_checks_and_missing_sensor_refs_cannot_reach_handle(self):
        self.questions = []
        result = self.start()
        self.assertEqual(result['status'], 'needs_review')
        self.assertNotIn('approve', result['pending_action']['actions'])
        self.assertIsNone(result['work_order'])

    def test_unrelated_followup_cannot_clear_unresolved_check(self):
        self.questions = ['voltage', 'alarm']
        result = self.start()
        self.assertEqual(result['status'], 'needs_review')
        self.assertIn('measurement', [g['kind'] for g in self.seen[-1]['sensor_fusion']['gaps']])

    def test_historical_gap_survives_a_successful_different_window(self):
        first = dict(request('P04-CAB'), start='2025-12-31T23:55:00Z', end='2025-12-31T23:59:00Z')
        self.questions = [first, 'alarm']
        self.assertEqual(self.start()['status'], 'needs_review')
        gaps = self.seen[-1]['sensor_fusion']['gaps']
        self.assertTrue(any(g['kind'] == 'no_samples' and g.get('end') == first['end'] for g in gaps))

    def test_short_window_cannot_hide_newer_conflict(self):
        early = '2026-01-01T00:00:10Z'
        self.raw['sources'] = [source(k, 'electricity', 'P04-CAB', 'current') for k in 'AB']
        self.raw['observations'] = [
            reading(k + str(i), k, 'current', 10 if k == 'B' and i else 1.2, 'A', at=at, uncertainty=0)
            for k in 'AB' for i, at in enumerate([early, PHOTO_TIME])
        ]
        self.questions = [dict(request('P04-CAB', selector='current'), end=early)]
        self.assertEqual(self.start()['status'], 'needs_review')
        fusion = self.seen[-1]['sensor_fusion']
        self.assertEqual([g['kind'] for g in fusion['gaps']], ['latest_unchecked'] * 2)
        self.assertFalse(any(f['current'] for f in fusion['facts']))
        self.assertFalse(any(c['kind'] == 'corroborated' for c in fusion['comparisons']))

    def test_batch_unavailable_reassessment_retries_without_resetting_budgets(self):
        with patch.object(SensorService, 'resolve', return_value=None):
            self.assertEqual(self.start()['status'], 'needs_review')
        self.assertIn('batch_unavailable', str(self.seen[-1]['sensor_fusion']['gaps']))
        self.assertEqual(self.submit('reassess')['status'], 'waiting_human')
        self.assertEqual(self.seen[-1]['remaining_evidence_requests'],
                         self.seen[0]['remaining_evidence_requests'] - 2)
        self.assertFalse(self.seen[-1]['sensor_fusion']['gaps'])
        self.assertNotIn('batch_unavailable', str(self.seen[-1]))
        self.assertIn('batch_unavailable', str(self.rt.records(self.sid, 'messages')))

    def test_equivalent_retry_clears_only_matching_window(self):
        original = SensorService.resolve
        self.questions = ['alarm', dict(request('P04-CAB'), end=PHOTO_TIME.replace('Z', '.0Z'))]
        calls = []

        def transient(service, state):
            calls.append(state)
            return original(service, state) if len(calls) > 1 else None

        with patch.object(SensorService, 'resolve', transient):
            self.assertEqual(self.start()['status'], 'waiting_human')
        self.assertFalse(self.seen[-1]['sensor_fusion']['gaps'])
        self.assertNotIn('batch_unavailable', str(self.seen[-1]))

    def test_bad_selector_is_never_journaled_or_echoed_to_model(self):
        self.questions = ['/private/local-file']
        self.assertEqual(self.start()['status'], 'needs_review')
        self.assertNotIn('/private', json.dumps([self.seen, self.rt.events(self.sid, 0)]))
        self.assertEqual(len(self.seen), 1)

    def test_partial_availability_keeps_a_source_gap(self):
        self.raw['sources'][1]['ready'] = False
        self.assertEqual(self.start()['status'], 'needs_review')
        gaps = self.seen[-1]['sensor_fusion']['gaps']
        self.assertIn(dict(kind='sensor_unavailable', source_id='M2', selector='alarm'), gaps)
        self.assertIn('M2 · 来源不可用', [g['detail'] for g in self.seen[-1]['source_gaps']])

    def test_stale_only_no_action_is_reviewed(self):
        for item in self.raw['observations']:
            if item['metric'] == 'alarm':
                item['observed_at'] = '2026-01-01T00:00:00Z'
        for source in self.raw['sources']:
            source['freshness_s'] = 1

        def model(name, state):
            def choose(_, inputs, schema, images):
                if not inputs['previous_evidence_requests']:
                    return model_output('evidence_request', request('P04-CAB'))
                return model_output('no_action', dict(severity='low', evidence_refs=['SN-A1'], gaps=[]))
            return choose

        self.model = model
        session = self.start()
        self.assertEqual(session['status'], 'needs_review')
        self.assertIn('有效证据', session['pending_action']['reason'])

    def test_distinct_alarms_dont_corroborate(self):
        self.raw['sources'][1]['alarm_code'] = 'unrelated'
        self.assertEqual(self.start()['status'], 'needs_review')
        fusion = self.seen[-1]['sensor_fusion']
        self.assertNotIn('corroborated', [c['kind'] for c in fusion['comparisons']])
        self.assertEqual(sum(c['kind'] == 'uncorroborated_alarm' for c in fusion['gaps']), 2)

    def test_fresh_alarms_at_different_instants_are_unresolved(self):
        self.raw['observations'][2]['observed_at'] = '2026-01-01T00:00:11.999999999Z'
        self.assertEqual(self.start()['status'], 'needs_review')
        self.assertIn('unaligned', [c['kind'] for c in self.seen[-1]['sensor_fusion']['gaps']])

    def test_no_backfill_after_first_creation(self):
        self.start(batch=False)
        original = self.sid
        self.start()
        self.assertEqual(self.sid, original)
        state = self.rt.graph.get_state({'configurable': {'thread_id': self.sid}}).values
        self.assertNotIn('sensor_pin', state)
        self.assertIsNotNone(self.rt.sensors.pin(self.record))
        self.assertNotIn('SN-A1', json.dumps(self.rt.events(self.sid, 0)))

    def test_later_revision_and_corruption_do_not_change_a_session(self):
        self.start()
        original = self.sid
        self.rt.sensors.import_bytes(json.dumps(fixture(binding_for(self.record), 2)).encode())
        with self.evidence._db(write=True) as db:
            db.execute('DELETE FROM sensor_observations_v1 WHERE digest=(SELECT digest FROM sensor_batches_v1 WHERE revision=1)')
        self.start(batch=False)
        self.assertEqual(self.sid, original)
        snapshot = self.rt.graph.get_state({'configurable': {'thread_id': self.sid}}).values
        self.assertEqual(snapshot['sensor_pin']['revision'], 1)
        self.assertEqual(self.rt.sensors.pin(self.record)['revision'], 2)
        self.assertIsNone(self.rt.sensors.resolve(snapshot))
        self.assertIn('SN-A1', json.dumps(self.rt.events(self.sid, 0)))
        with self.assertRaises(Conflict):
            self.submit('approve')
        self.assertEqual(self.submit('request_review')['status'], 'needs_review')

    def test_query_authorization_before_adapter_execution(self):
        self.start()
        state = initial_state(self.sid, self.record, limits(self.rt.settings))
        state['sensor_pin'] = self.rt.sensors.pin(self.record)
        with patch.object(self.rt.sensors, 'query', side_effect=AssertionError) as adapter:
            for question in ('bash run', '/private', 'alarm@P03-DRAIN', 'EVT-API-OTHER', 'https://private'):
                payload = request(state['location'], selector=question)
                msg = Message(self.event, 'id', 'analysis', 'sense', 'evidence_request', '核验', payload)
                ctx = Context(state, 'sense', msg)
                result = self.rt.registry.invoke(ctx, Request('sensor.electricity', payload))
                self.assertIn(result.outcome, ('denied', 'invalid_arguments'))
                self.assertNotIn(question, json.dumps(ctx.events))
                self.assertEqual(ctx.events[0][0], 'tool.rejected')
            safe = request(state['location'])
            for arguments in (safe, dict(safe, path='/private'), dict(safe, session_id='foreign')):
                self.assertIn(self.rt.registry.invoke(ctx, Request('sensor.electricity', arguments)).outcome,
                              ('denied', 'invalid_arguments'))
            adapter.assert_not_called()

    def test_sensor_payload_uses_same_provider_transmission_policy(self):
        self.start()
        settings = load(self.root, {}, {'model.base_url':'https://example.invalid/v1',
                                        'model.analysis_model':'test', 'model.summarize_model':'test'})
        opener = Mock()
        for name in ('analysis', 'summarize'):
            model = Multimodal(name, None, opener, settings)
            with self.assertRaisesRegex(ModelError, 'data_policy_denied'):
                model('input', self.seen[-1], {}, {})
        opener.assert_not_called()

    def test_offline_dataset_is_excluded_from_commercial_runs(self):
        self.assertIn('sensors', selected_suites(SimpleNamespace(suite='all', real=False)))
        self.assertNotIn('sensors', selected_suites(SimpleNamespace(suite='all', real=True)))
        with self.assertRaises(ValueError):
            selected_suites(SimpleNamespace(suite='sensors', real=True))
        cases = dataset('sensors')['cases']
        self.assertGreaterEqual(len(cases), 20)
        with patch('urllib.request.OpenerDirector.open', side_effect=AssertionError) as network:
            for case in cases:
                with self.subTest(case=case['case_id']), tempfile.TemporaryDirectory() as root:
                    result = run_case(case, root)
                    self.assertTrue(result['passed'], result)
            network.assert_not_called()
