import json
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch

from agent_runtime.graph import initial_state
from agent_runtime.runtime import Runtime, limits
from agent_runtime.tools import Context, Request, build_registry
from incident_agents import analysis_turn
from incident_agents.contracts import ContractError, IncidentContext
from roadwatch_config import load
from roadwatch_evaluation.common import dataset
from roadwatch_evaluation.tools import run_case
from robot_gateway import RobotConfig
from test_incident_agents import CASE, EVIDENCE, POINT, message, model_output
from test_swarm_runtime import META, capture, runtime, wait


class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.state = initial_state('session', dict(
            event_id=CASE, evidence_id=EVIDENCE, inspection_point_id=POINT,
            source_type='mock_robot', risk_level='low', robot_id='TRON1-01',
        ), limits())
        self.service = Mock()
        self.robot = Mock(config=RobotConfig(enabled=True, source='mock'))
        self.registry = build_registry(self.service, self.robot, embedding_allowed=False)

    def test_discovery_has_no_io_and_rechecks_robot_scope(self):
        catalog = {r['tool']: r for r in self.registry.discover('analysis', self.state)}
        self.assertTrue(catalog['robot.status']['available'])
        self.assertTrue(catalog['knowledge.search']['available'])
        self.assertNotIn('lesson.submit', catalog)
        self.assertEqual([r['tool'] for r in self.registry.discover('rag', self.state)], ['knowledge.search'])
        self.assertEqual(list(self.registry.discover('operator', self.state)), [])
        self.assertNotIn('http:', json.dumps(catalog))
        self.robot.config = replace(self.robot.config, robot_id='different')
        msg = message('analysis', 'sense', 'evidence_request', {'operation': 'robot.status'})
        result = self.registry.invoke(Context(self.state, 'sense', msg), Request('robot.status'))
        self.assertEqual(result.outcome, 'denied')
        self.assertFalse(self.robot.mock_calls or self.service.mock_calls)

    def test_legacy_local_search_needs_no_embedding_permission(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        with patch('agent_runtime.runtime.load', return_value=load(root, {})):
            rt = Runtime(root, self.service, self.service.rag)
        self.addCleanup(rt.close)
        tools = {t['tool']: t for t in rt.registry.discover('analysis', self.state)}
        self.assertTrue(tools['knowledge.search']['available'])

    def test_closed_request_shapes(self):
        for query in ('https://invalid.example', '/private', 'SELECT * FROM evidence',
                      'bash script', 'EVT-API-OTHER'):
            msg = message('analysis', 'rag', 'knowledge_request', {'query': query})
            ctx = Context(self.state, 'rag', msg)
            result = self.registry.invoke(ctx, Request('knowledge.search', msg.payload))
            self.assertEqual(result.outcome, 'invalid_arguments')
            self.assertEqual(ctx.events[0][0], 'tool.rejected')
            self.assertNotIn(query, json.dumps(ctx.events, ensure_ascii=False))
        msg = message('analysis', 'sense', 'evidence_request', {'operation': 'incident.history'})
        ctx = Context(self.state, 'sense', msg)
        for key in ('url', 'caller', 'path', 'sql', 'command', 'session_id', 'incident_id', 'tool'):
            result = self.registry.invoke(ctx, Request('incident.history', {key: 'invalid'}))
            self.assertEqual(result.outcome, 'invalid_arguments')
        self.assertEqual(self.registry.invoke(ctx, Request('arbitrary')).outcome, 'denied')
        self.assertFalse(self.service.mock_calls)

    def test_context_cannot_authorize_a_citation_or_unlisted_operation(self):
        incoming = message('sense', 'analysis', 'evidence_bundle', {
            'observations': [], 'gaps': [], 'operational_result': {'tool': 'robot.status'},
        })
        context = IncidentContext(CASE, EVIDENCE, POINT)
        for kind, payload in (
            ('no_action', dict(severity='low', evidence_refs=['robot.status'], gaps=[])),
            ('evidence_request', dict(operation='lesson.submit')),
            ('evidence_request', dict(operation='incident.history', incident_id=CASE)),
        ):
            with self.assertRaises(ContractError):
                analysis_turn(context, incoming, lambda *_: model_output(kind, payload))

    def test_gateway_status_and_order_projection(self):
        self.service.evidence.incident_record.return_value = {'robot_id': 'TRON1-01'}
        status = dict(state='live', camera_fresh=True, gateway_frame_fresh=True, age_s=0.2,
                      max_frame_age_s=5, stream_state='streaming', http_reachable=True,
                      source_status={'age_s': 6, 'last_error': 'private'})
        self.robot.status.return_value = status

        def read(tool):
            msg = message('analysis', 'sense', 'evidence_request', {'operation': tool})
            return self.registry.invoke(Context(self.state, 'sense', msg), Request(tool))

        self.assertEqual(read('robot.status').outcome, 'stale')
        status['source_status']['age_s'] = .3
        current = read('robot.status')
        self.assertEqual(current.outcome, 'success')
        self.assertNotIn('private', json.dumps(current.public()))
        self.service.get_session.return_value = dict(
            incident_id=CASE, work_order_version=4, work_order={'status': 'approved', 'note': 'private'})
        self.assertEqual(read('work_order.status').data, {'version': 4, 'status': 'approved'})
        self.service.get_session.assert_called_once_with('session')
        self.state['limits']['evidence'] = 0
        self.assertEqual(read('incident.history').reason, 'round_limit')
        self.service.evidence.history_counts.assert_not_called()

    def test_search_failure_and_scope_rejection_are_distinct(self):
        from roadwatch_rag import EmbeddingError, IndexNotReady
        from roadwatch_rag.store import NoEligibleKnowledge
        self.service.evidence.incident_record.return_value = dict(
            evidence_id=EVIDENCE, inspection_point_id=POINT, robot_id='TRON1-01',
            source_type='mock_robot', category='other')
        registry = build_registry(self.service)
        msg = message('analysis', 'rag', 'knowledge_request', {'query': '配电'})
        ctx = Context(self.state, 'rag', msg)
        for error, expected, reason in (
            (EmbeddingError('data_policy_denied'), 'denied', 'data_policy_denied'),
            (EmbeddingError('private'), 'failed', 'embedding_failed'),
            (NoEligibleKnowledge(), 'unavailable', 'no_corpus'),
            (IndexNotReady(), 'unavailable', 'index_not_ready'),
            (OSError('private'), 'failed', 'service_error'),
        ):
            self.service.rag.return_value.search.side_effect = error
            result = registry.invoke(ctx, Request('knowledge.search', msg.payload))
            self.assertEqual((result.outcome, result.reason), (expected, reason))
        self.assertNotIn('private', json.dumps(ctx.events))

    def test_offline_suite(self):
        cases = dataset('tools')['cases']
        self.assertGreaterEqual(len(cases), 12)
        with patch('urllib.request.OpenerDirector.open', side_effect=AssertionError) as network:
            for case in cases:
                with self.subTest(case=case['case_id']), tempfile.TemporaryDirectory() as root:
                    result = run_case(case, Path(root))
                    self.assertTrue(result['passed'], result)
            network.assert_not_called()


class JournalTests(unittest.TestCase):
    def prepare(self, overrides=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        self.seen = []

        def scripted(agent, state):
            def infer(_, inputs, schema, images):
                self.seen.append(inputs)
                if not inputs['previous_evidence_requests']:
                    return model_output('evidence_request', dict(operation='incident.history'))
                return model_output('needs_review', dict(severity='low', evidence_refs=list(images), gaps=[]))
            return infer

        self.model = scripted
        self.rt = runtime(tmp.name, scripted, overrides=overrides)
        self.addCleanup(lambda: self.rt.close())
        self.event, _ = self.rt.evidence.report(capture(self.rt.evidence), META)

    def start(self):
        return self.rt.create_session(self.event['id'])

    def tools(self, sid):
        return [(e['type'], e['payload']) for e in self.rt.events(sid, 0) if e['type'].startswith('tool.')]

    def test_incident_history_is_local_by_default(self):
        self.prepare()
        with patch.object(self.rt.evidence, 'history_counts', return_value={'2026-04-01': 23}):
            wait(self.rt, self.start(), 'needs_review')
        self.assertNotIn('2026-04-01', str(self.seen))
        self.assertNotIn('23 次', str(self.seen))

    def test_only_trusted_opt_in_projects_incident_counts_once(self):
        endpoint = 'https://synthetic.invalid'
        self.prepare({'model.base_url': endpoint, 'model.trusted_base_url': endpoint,
                      'privacy.allow_operational_history': True})
        with patch.object(self.rt.evidence, 'history_counts', return_value={'2026-04-01': 23}):
            sid = self.start()
            wait(self.rt, sid, 'needs_review')
        self.assertEqual(str(self.seen).count('2026-04-01'), 1)
        from agent_runtime.history import project_history
        state = self.rt.graph.get_state({'configurable': {'thread_id': sid}}).values
        self.rt.settings = load(Path(self.root), {}, {'model.base_url': endpoint,
                                'privacy.allow_operational_history': True,
                                'privacy.allow_external_evidence_upload': True})
        self.assertNotIn('2026-04-01', str(project_history(self.rt, state, self.seen[-1])))

    def test_recovered_request_prose_is_never_forwarded(self):
        from agent_runtime.history import project_history
        self.prepare()
        previous = [dict(source='iot', question='private', unexpected='private')]
        safe = project_history(self.rt, {}, {'previous_evidence_requests': previous})
        self.assertEqual(safe['previous_evidence_requests'], [{'source': 'iot'}])

    def test_cancel_during_history_discards_late_result(self):
        self.prepare()
        entered, release = threading.Event(), threading.Event()

        def slow(incident):
            entered.set()
            release.wait(5)
            return {'2026-04-01': 23}

        with patch.object(self.rt.evidence, 'history_counts', slow):
            sid = self.start()
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(self.tools(sid)[-1][0], 'tool.started')
                self.rt.control(sid, 'cancel')
            finally:
                release.set()
            self.rt.pool.shutdown(wait=True)
        events = self.tools(sid)
        self.assertEqual(events[-1][1]['reason'], 'cancelled')
        self.assertEqual(events[-1][1]['call_id'], events[-2][1]['call_id'])
        self.assertNotIn('2026-04-01', json.dumps(self.rt.events(sid, 0)))

    def test_interrupted_attempt_is_charged_across_restart(self):
        self.prepare({'langgraph.max_tool_calls': 1})
        with patch.object(self.rt, 'schedule'):
            sid = self.start()
        with self.rt.db(True) as db:
            db.execute("UPDATE sessions SET status='running' WHERE id=?", (sid,))
            self.rt.emit(db, sid, 'tool.started', dict(call_id='lost', tool='evidence.load'))
        self.rt.close()
        self.rt = runtime(self.root, self.model)
        wait(self.rt, sid, 'failed')
        self.rt.control(sid, 'retry')
        wait(self.rt, sid, 'failed')
        events = self.tools(sid)
        self.assertEqual([kind for kind, _ in events], [
            'tool.started', 'tool.failed', 'tool.rejected', 'tool.rejected',
        ])
        self.assertEqual(events[1][1]['reason'], 'interrupted')
        self.assertFalse(self.seen)

    def test_committed_turn_replays_without_repeating_adapter(self):
        self.prepare()
        run = self.rt.run

        def after_commit(node, state, fn):
            result = run(node, state, fn)
            if node == 'sense' and state['messages'][-1]['kind'] == 'evidence_request':
                raise RuntimeError('stop before checkpoint')
            return result

        with patch.object(self.rt, 'run', after_commit):
            sid = self.start()
            wait(self.rt, sid, 'failed')
        self.rt.control(sid, 'retry')
        wait(self.rt, sid, 'needs_review')
        events = self.tools(sid)
        self.assertEqual([data['tool'] for kind, data in events if kind == 'tool.started'],
                         ['evidence.load', 'incident.history'])
        self.assertEqual(events[-1][1]['outcome'], 'empty')
        self.assertEqual(events[-1][1]['call_id'], events[-2][1]['call_id'])
        self.assertNotEqual(events[0][1]['call_id'], events[-1][1]['call_id'])
        first, last = self.seen
        for key in ('evidence', 'tools'):
            self.assertEqual(first['remaining_budgets'][key] - 1, last['remaining_budgets'][key])
        self.assertFalse(any(r['tool'] == 'incident.history' for r in last['operational_results']))
        self.assertEqual(len(last['observations']), 1)
        self.assertNotIn('file_path', json.dumps(events))
