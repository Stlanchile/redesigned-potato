import unittest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from agent_runtime.graph import build_graph, initial_state
from test_incident_agents import EVIDENCE, CASE, POINT, AT, model_output
from incident_agents.contracts import Observation


class Services:
    def __init__(self):
        self.fixture = True

    def observations(self, state):
        return (Observation(EVIDENCE, 'photo', EVIDENCE, POINT, None, 'test', True),)

    def read(self, query):
        return ()

    def run(self, name, state, fn):
        return fn()

    def rag(self):
        return self

    def search(self, query, **kwargs):
        return [dict(id='k', document_id='d', version='1', text='test', fixture=True)]

    def submit_lesson(self, candidate):
        return 'candidate'

    def model(self, name, state):
        def respond(instructions, inputs, schema, images):
            if name == 'summarize':
                return dict(
                    overview='test', lesson=dict(title='test', body='test', evidence_refs=[EVIDENCE])
                )
            if not inputs['knowledge']:
                return model_output('knowledge_request', {'query': 'inspection'})
            return model_output(
                'plan',
                dict(
                    severity='low',
                    evidence_refs=[EVIDENCE],
                    knowledge_refs=['k'],
                    findings=['test'],
                    gaps=[],
                    steps=[
                        dict(id='1', action='inspect', owner_role='operator', completion_check='verify')
                    ],
                ),
            )

        return respond


class Workflow(unittest.TestCase):
    def test_graph(self):
        graph = build_graph(Services(), InMemorySaver())
        cfg = {'configurable': {'thread_id': 'test'}}
        state = initial_state(
            'test',
            dict(
                event_id=CASE,
                evidence_id=EVIDENCE,
                inspection_point_id=POINT,
                risk_level='low',
                source_type='mock_robot',
            ),
            dict(evidence=3, knowledge=3),
        )
        result = graph.invoke(state, cfg)
        for action in ('approve', 'acknowledge', 'feedback', 'return_for_followup', 'feedback', 'accept'):
            self.assertIn(action, result['__interrupt__'][0].value['actions'])
            update = dict(
                order_id='WO-' + CASE,
                action=action,
                actor='operator',
                at=AT,
                note='ok',
                evidence_refs=[EVIDENCE] if action == 'feedback' else [],
                fixture=True,
            )
            result = graph.invoke(
                Command(
                    resume=dict(
                        action=action, action_id=str(len(result['messages'])), note='ok', update=update
                    )
                ),
                cfg,
            )
        self.assertEqual(result['lesson_id'], 'candidate')
        self.assertEqual(result['messages'][-1]['kind'], 'incident_report')
