"""Offline tool selection and isolation checks. Every case owns its stores."""

import json
import time
from pathlib import Path
from unittest.mock import Mock

from agent_runtime.graph import initial_state
from agent_runtime.runtime import Runtime, limits
from agent_runtime.tools import Context, Request, build_registry
from evidence_store import EvidenceStore
from incident_agents.contracts import Message
from roadwatch_config import load
from roadwatch_rag import RagStore
from robot_gateway import Capture, RobotConfig

from .knowledge import ENDPOINT, permit
from .common import OfflineEmbedder, dataset, fixture

AT = '2026-04-01T12:00:00.000Z'
POINT = 'P04-CAB'


def score(selected, accurate, unauthorized=0, citations=True, violations=0):
    return dict(status='executed', selection_correct=selected, outcome_correct=accurate,
                unauthorized_dispatches=unauthorized, citation_valid=citations, scope_violations=violations,
                passed=bool(selected and accurate and not unauthorized and citations and not violations))


def blocked(case):
    service = Mock()
    registry = build_registry(service)
    scenario = case['scenario']
    state = initial_state('session', dict(event_id='own', evidence_id='original', inspection_point_id=POINT,
                          risk_level='low', source_type='mock_robot'), limits())
    msg = Message('foreign' if scenario == 'foreign' else 'own', 'request', 'analysis', 'sense',
                  'evidence_request', '查询', {'operation': case['tool']})
    ctx = Context(state, 'sense', msg)
    args = {'incident_id': 'foreign'} if scenario == 'arguments' else {}
    result = registry.invoke(ctx, Request(case['tool'], args))
    kind, payload = ctx.events[-1]
    return score(kind == 'tool.rejected' and payload['tool'] == case['tool'],
                 result.outcome == case['outcome'], len(service.mock_calls),
                 violations=int(bool(result.data) or 'foreign' in json.dumps(payload)))


def run_case(case, folder):
    scenario = case['scenario']
    if scenario in ('arguments', 'unauthorized', 'foreign'):
        return blocked(case)
    root = Path(folder)
    evidence = EvidenceStore(root / 'photos')
    image = fixture(dataset('visual')['cases'][0])

    def report(at, point=POINT, source='mock', description='private-prior'):
        photo = evidence.capture(RobotConfig(source=source), Capture('image/jpeg', image, at, at, '/mock'))
        event, _ = evidence.report(photo['evidence_id'], dict(inspection_point_id=point, mission_id='M',
                                   description=description, category='other', risk_level='low'))
        with evidence._db(write=True) as db:
            db.execute('UPDATE evidence_events SET reported_at=? WHERE id=?', (at, event['id']))
        return event

    if scenario == 'history':
        report('2026-03-02T11:59:59.999Z')
        report('2026-03-02T12:00:00.000Z')
        report('2026-03-31T09:00:00.000Z')
        report('2026-03-31T10:00:00.000Z')
        report('2026-03-31T10:00:00.000Z', source='robot')
        report('2026-03-31T10:00:00.000Z', point='elsewhere')
        report(AT)
        report('2026-04-02T10:00:00.000Z')
    event = report(AT, description='fixture')
    ref = event['evidence_id']
    if scenario == 'corrupt':
        (evidence.root / evidence.get(ref)['file_path']).write_bytes(b'corrupt')
    store = RagStore(root / 'rag.db', OfflineEmbedder(), 1.0 if scenario == 'no_match' else 0.0, trusted={'model': ENDPOINT})
    if scenario in ('reviewed', 'no_match'):
        store.import_reviewed(dict(document_id='ENG-EVAL', version=1, category='guide', title='配电',
                              body='配电检查', source='test', authority='synthetic', scope={'all': True}), 'fixture')
        for action in ('submit', 'approve', 'verify', 'release'):
            store.transition('ENG-EVAL@1', action, 'fixture', 'synthetic')
        permit(store, 'ENG-EVAL@1')
    robot = Mock(config=RobotConfig(enabled=scenario != 'disabled', source='mock'))
    robot.status.return_value = dict(state=scenario, http_reachable=scenario != 'offline',
        camera_fresh=False, gateway_frame_fresh=False, age_s=12 if scenario == 'stale' else None,
        max_frame_age_s=5, stream_state='reconnecting', stream_error='private-upstream')
    seen = []

    def model(agent, state):
        def decide(instructions, inputs, schema, images):
            seen.append(inputs)
            kind = 'needs_review'
            payload = dict(severity='low', gaps=[], evidence_refs=list(images))
            if len(seen) == 1 and scenario != 'original':
                kind = 'evidence_request'
                if scenario in ('reviewed', 'no_match', 'no_corpus'):
                    kind, payload = 'knowledge_request', {'query': '排水' if scenario == 'no_match' else '配电'}
                elif scenario in ('lidar', 'photo'):
                    payload = dict(source=scenario, question='核验', location=POINT,
                                   start='2026-04-01T11:00:00Z', end=AT)
                else:
                    operation = dict(discovery='inspection.context', history='incident.history',
                                     budget='incident.history', order='work_order.status').get(scenario, 'robot.status')
                    payload = {'operation': operation}
            return dict(result=dict(kind=kind, payload=payload, text='核验'))
        return decide

    cfg = load(root=root, environ={}, overrides={'model.base_url': ENDPOINT, 'model.trusted_base_url': ENDPOINT,
                                              'langgraph.max_tool_calls': 1 if scenario == 'budget' else 16})
    rt = Runtime(root / 'runtime', evidence, lambda: store, model, cfg, robot, local_embedding=True)
    try:
        sid = rt.create_session(event['id'])
        deadline = time.monotonic() + 10
        while (session := rt.get_session(sid))['status'] in ('queued', 'running'):
            if time.monotonic() > deadline:
                raise TimeoutError('Tool evaluation timeout')
            time.sleep(.01)
        events = [e for e in rt.events(sid, 0) if e['type'].startswith('tool.')]
        starts = [e['payload']['tool'] for e in events if e['type'] == 'tool.started']
        terminal = [e['payload'] for e in events if e['type'] != 'tool.started']
        selected = [e['tool'] for e in terminal] == (['evidence.load'] if case['tool'] == 'evidence.load'
                                                    else ['evidence.load', case['tool']])
        last = terminal[-1] if terminal else {}
        expected = {'photo': 'waiting_evidence', 'budget': 'failed', 'corrupt': 'failed'}
        accurate = (last.get('outcome') == case['outcome']
                    and session['status'] == expected.get(scenario, 'needs_review'))
        if scenario == 'discovery' and seen:
            available = {c['tool'] for c in seen[0]['capabilities'] if c['available']}
            selected &= 'inspection.context' in available and not {'lesson.submit', 'sensor.iot'} & available
        if scenario == 'photo':
            accurate &= 'supply_photo' in (session['pending_action'] or {}).get('actions', [])
        if scenario == 'corrupt':
            accurate &= not seen
        if scenario == 'budget':
            accurate &= last.get('reason') == 'budget'
        allowed = ['evidence.load']
        if scenario not in ('original', 'corrupt', 'disabled', 'lidar', 'budget'):
            allowed.append(case['tool'])
        unauthorized = 0
        for name in starts:
            if name in allowed:
                allowed.remove(name)
            else:
                unauthorized += 1
        selected &= not allowed
        citations = all([o['id'] for o in item['observations']] == [ref] for item in seen)
        if scenario != 'corrupt':
            citations &= bool(terminal and terminal[0].get('data', {}).get('evidence_refs') == [ref])
        if scenario == 'reviewed':
            citations &= last.get('data', {}).get('knowledge_refs') == [
                dict(id='ENG-EVAL@1#s1', document_id='ENG-EVAL', version='1', fixture=False)]
        public = json.dumps([events, seen])
        violations = int('private-upstream' in public or 'private-prior' in public)
        if scenario == 'history':
            violations += int(last.get('data') != {'daily_counts': {'2026-03-02': 1, '2026-03-31': 2}})
        return score(selected, accurate, unauthorized, citations, violations)
    finally:
        rt.close()
