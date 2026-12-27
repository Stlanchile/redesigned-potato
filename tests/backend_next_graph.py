"""B09 continue the same case through the registered read-only LangGraph tools."""

import json
from unittest.mock import patch

from backend_next_support import TRACE, uid

from agent_runtime import rehearsal


def exercise(case, scene, decision, linked):
    a, b = scene.a, scene.b
    case.assertFalse(a.call('capabilities')['live'])
    catalog = a.call('workflows')['catalog']
    steps = [dict(role=i['role'], tool=i['tool'], checkpoint=i['tool'] == 'citation.read') for i in catalog]
    args = dict(action='create', name='会商演练', steps=steps, retries=1)
    a.post('workflows', expect=403, **(args | {'steps': [dict(steps[0], tool='lesson.submit')]}))
    a.post('workflows', expect=400, **(args | {'retries': 10}))
    flow = b.post('workflows', **args)
    a.post('workflows', 1, id=flow['id'], reason='修订重试次数', **(args | {'action': 'revise', 'retries': 0}))
    case.assertEqual(len(b.call('workflows?id=' + flow['id'])['history']), 2)
    inputs = dict(
        action='start',
        workflow_id=flow['id'],
        workflow_version=1,
        assessment_id=decision['id'],
        citation_id=linked['id'],
        order_id=TRACE['order'],
    )
    with patch.object(rehearsal, 'project', side_effect=TimeoutError):
        failed = b.post('runs', **inputs)
    case.assertEqual((failed['status'], len(failed['calls'])), ('failed', 2))
    run = a.post('runs', **inputs)
    case.assertEqual(run['status'], 'waiting_human')
    case.assertEqual(run['calls'][-1]['payload']['data'], linked['citation'])
    case.assertEqual(run['calls'][0]['payload']['data']['evidence_id'], decision['evidence_id'])
    case.assertEqual(run['model_calls'], 0)
    stream = 'runs/stream?id=' + run['id']

    def events(seat, **headers):
        raw = seat.call(stream, headers=headers, raw=True)
        return [json.loads(s[6:]) for s in raw.decode().splitlines() if s.startswith('data: ')]

    part = events(b)
    case.assertEqual(part[-1]['type'], 'approval.required')
    case.assertTrue(all(i['schema_version'] == 1 and i['incident_id'] == decision['event_id'] for i in part))
    scene.restart()
    a, b = scene.a, scene.b
    run_id = run['id']
    checkpoint = run['checkpoint_id']
    case.assertEqual(a.call('runs?id=' + run_id)['checkpoint_id'], checkpoint)
    command = dict(
        action_id=uid(),
        expected_version=1,
        id=run_id,
        action='approve',
        reason='依据已核实',
        checkpoint_id=checkpoint,
    )
    a.call('runs', command | {'action_id': uid(), 'checkpoint_id': uid()}, 409)
    done = b.call('runs', command)
    case.assertEqual(a.call('runs', command), done)
    case.assertEqual(done['status'], 'completed')
    case.assertEqual(done['calls'][-1]['payload']['data']['status'], 'closed')
    case.assertEqual(done['template']['version'], 1)
    rest = events(a, **{'Last-Event-ID': str(part[-1]['sequence'])})
    case.assertEqual(part + rest, events(b))
    case.assertEqual([s['sequence'] for s in part + rest], list(range(1, done['sequence'] + 1)))
    fork = dict(id=run_id, action='fork', from_version=1, checkpoint_id=checkpoint, reason='历史会商复查')
    child = a.post('runs', **fork)
    case.assertEqual(child['parent']['id'], run_id)
    case.assertEqual(child['status'], 'waiting_human')
    rejected = b.post(
        'runs', 1, id=child['id'], action='reject', checkpoint_id=child['checkpoint_id'], reason='退回'
    )
    case.assertEqual(rejected['status'], 'rejected')
    case.assertEqual(len(rejected['calls']), 3)
    case.assertEqual(a.call('/api/work-orders/' + TRACE['order'])['version'], 7)
    case.assertEqual(b.call('repairs?event_id=' + decision['event_id'])['total'], 3)
    case.assertEqual(a.call('runs?mission_id=' + decision['mission_id'])['total'], 3)
    TRACE.update(workflow=flow['id'], run=run_id, checkpoint=checkpoint, branch=child['id'])
    return fork
