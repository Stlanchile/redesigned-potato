import unittest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from agent_runtime.tools import build_registry
from agent_runtime.graph import build_graph, initial_state
from test_incident_agents import EVIDENCE, CASE, POINT, AT, model_output
from incident_agents.contracts import Observation


class Services:
    def __init__(self):
        self.evidence = self
        self.registry = build_registry(self)

    def incident_record(self, incident):
        if incident == CASE:
            return dict(evidence_id=EVIDENCE, inspection_point_id=POINT, robot_id='TRON1-01',
                        source_type='mock_robot', category='other')

    def observations(self, state):
        return (Observation(EVIDENCE, 'photo', EVIDENCE, POINT, None, 'test', True),)

    def remaining_tools(self, state):
        return max(0, state['limits']['tools'] - len(state.get('tool_results', ())))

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


def workflow(choose=None, *, risk='low', evidence=3, knowledge=3, store=None):
    service = Services()
    if choose:
        service.model = lambda name, state: lambda _, inputs, *args: choose(inputs)
    if store:
        service.rag = lambda: store
    graph = build_graph(service, InMemorySaver())
    cfg = {'configurable': {'thread_id': 'case'}}
    state = initial_state(
        'case',
        dict(
            event_id=CASE,
            evidence_id=EVIDENCE,
            inspection_point_id=POINT,
            risk_level=risk,
            source_type='mock_robot',
            robot_id='TRON1-01',
        ),
        dict(evidence=evidence, knowledge=knowledge, tools=16),
    )
    return graph, cfg, state


class Workflow(unittest.TestCase):
    def test_graph(self):
        graph, cfg, state = workflow()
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
