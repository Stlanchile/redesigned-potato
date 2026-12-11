import unittest
from unittest.mock import Mock
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from agent_runtime.graph import build_graph, initial_state
from incident_agents.contracts import ContractError
from test_incident_agents import CASE, EVIDENCE, POINT, model_output, request
from test_swarm_graph import Services


class Branches(unittest.TestCase):
    def invoke(self, choose, *, risk='low', evidence=3, knowledge=3, store=None):
        self.service = Services()
        self.service.model = lambda name, state: lambda _, inputs, *args: choose(inputs)
        if store:
            self.service.rag = lambda: store
        self.graph = build_graph(self.service, InMemorySaver())
        self.cfg = {'configurable': {'thread_id': 'case'}}
        state = initial_state(
            'case',
            dict(
                event_id=CASE,
                evidence_id=EVIDENCE,
                inspection_point_id=POINT,
                risk_level=risk,
                source_type='mock_robot',
            ),
            dict(evidence=evidence, knowledge=knowledge),
        )
        return self.graph.invoke(state, self.cfg)

    def test_evidence_budget_and_missing_sensors(self):
        def choose(inputs):
            n = len(inputs['previous_evidence_requests'])
            return model_output('evidence_request', request('water', str(n)))

        result = self.invoke(choose, evidence=2)
        self.assertEqual(result['messages'][-1]['kind'], 'needs_review')
        self.assertEqual(sum(m['kind'] == 'evidence_request' for m in result['messages']), 2)
        self.assertEqual(result['messages'][-2]['payload']['gaps'][0]['status'], 'missing')

    def test_knowledge_budget_no_results(self):
        store = Mock()
        store.search.return_value = []
        result = self.invoke(
            lambda _: model_output('knowledge_request', {'query': str(store.search.call_count)}),
            knowledge=2,
            store=store,
        )
        self.assertEqual(store.search.call_count, 2)
        self.assertIn('轮次', result['__interrupt__'][0].value['reason'])
        self.assertTrue(any(m['text'] == '未找到相关知识。' for m in result['messages']))

    def test_no_action_and_review_are_open(self):
        for kind in ('no_action', 'needs_review'):
            result = self.invoke(
                lambda _: model_output(kind, dict(severity='low', evidence_refs=[EVIDENCE], gaps=[])),
                risk='high',
            )
            self.assertIn('record_review', result['__interrupt__'][0].value['actions'])
            self.assertNotIn('lesson_id', result)

    def test_invalid_and_timed_out_model(self):
        with self.assertRaises(ContractError):
            self.invoke(lambda _: {})
        with self.assertRaises(TimeoutError):
            self.invoke(Mock(side_effect=TimeoutError))

    def test_photo_interrupt(self):
        result = self.invoke(lambda _: model_output('evidence_request', request('photo', '补拍不同角度')))
        self.assertIn('supply_photo', result['__interrupt__'][0].value['actions'])
        result = self.graph.invoke(
            Command(resume=dict(action='request_review', note='现场条件不足', action_id='review')), self.cfg
        )
        self.assertIn('record_review', result['__interrupt__'][0].value['actions'])

    def test_high_risk_plan_stops_before_order(self):
        def choose(inputs):
            if not inputs['knowledge']:
                return model_output('knowledge_request', {'query': 'doc'})
            return model_output(
                'plan',
                dict(
                    severity='low',
                    findings=['test'],
                    evidence_refs=[EVIDENCE],
                    knowledge_refs=['k'],
                    gaps=[],
                    steps=[dict(id='1', action='inspect', owner_role='team', completion_check='note')],
                ),
            )

        result = self.invoke(choose, risk='high')
        self.assertIn('风险', result['__interrupt__'][0].value['reason'])
        self.assertFalse(any(m['kind'] == 'work_order' for m in result['messages']))
