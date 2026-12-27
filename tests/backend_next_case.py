"""Exercise continuation through existing order actions and the governed local CLI."""

import json
import os
import subprocess
import sys

from backend_next_support import TRACE, uid


def transition(scene, action, ref):
    args = [
        sys.executable,
        '-B',
        '-m',
        'roadwatch_rag',
        action,
        ref,
        '--actor',
        '演练核验员',
        '--reason',
        '核对合成原文',
    ]
    if action == 'verify':
        path = scene.root / 'attestation.json'
        path.write_text(json.dumps({'authority': '演练复核组'}))
        args += ['--attestation', str(path)]
    env = dict(
        PATH=os.environ['PATH'],
        HOME=str(scene.root),
        ROADWATCH_PROFILE='development',
        ROADWATCH_RAG_DB_PATH=str(scene.settings['rag.db_path']),
    )
    return subprocess.run(args, env=env, check=True, capture_output=True, timeout=15)


def order_action(a, oid, action, version):
    return a.call(
        '/api/work-orders/' + oid + '/actions',
        dict(action=action, expected_version=version, action_id=uid(), note='核实 ' + action),
    )


def after(a, mid, event):
    return a.mission(mid, resource='captures', target_id='EX-CRACK', event_id=event)['evidence_id']


def field_work(case, scene, mid, event, oid, photo):
    a, b = scene.a, scene.b
    detail = b.call('/api/work-orders/' + oid)
    case.assertIsNone(detail['incident_id'])
    case.assertEqual(detail['related_incident_id'], event)
    related = dict(order_id=oid, event_id=event, reason='核对材料')
    order_action(a, oid, 'approve', 1)
    order_action(a, oid, 'acknowledge', 2)
    transfer = dict(
        related,
        action='transfer',
        order_version=3,
        title='合成维修',
        requirements='维修后拍照',
        owner_role='维修席',
    )
    repair = b.post('repairs', **transfer)
    b.post('repairs', expect=409, **transfer)
    child = repair['child_id']
    for version, action in enumerate(('approve', 'acknowledge', 'feedback', 'accept'), 1):
        order_action(a, child, action, version)
    case.assertEqual(b.call('repairs?id=' + repair['id'])['child']['status'], 'resolved')
    attachment = a.upload(mid, 'EX-CRACK', 'attachment', 'feedback.txt', b'fixture-only')
    for version in (3, 5):
        receipt = b.post(
            'repairs',
            **related,
            action='feedback',
            order_version=version,
            after_id=after(a, mid, event),
            attachment_ids=[attachment['id']],
        )
        case.assertEqual(receipt['original_id'], photo['evidence_id'])
        case.assertEqual(receipt['order_receipt']['version'], version + 1)
        order_action(a, oid, 'return_for_followup' if version == 3 else 'accept', version + 1)
    case.assertEqual(a.call('/api/work-orders/' + oid)['version'], 7)
    detail = b.call('repairs?event_id=' + event)
    case.assertEqual({v['order_id']: v['status'] for v in detail['orders']}, {oid: 'resolved', child: 'resolved'})
    case.assertIsNone(detail['primary']['order_id'])
    case.assertEqual(a.call(detail['items'][0]['original_url'], raw=True), scene.source.jpeg)
    case.assertEqual(b.call('verifications?event_id=' + event)['site_status'], 'unverified')
    a.post(
        'materials',
        action='case',
        verification_id=event,
        title='抢先',
        body='未核实',
        scope={'all': True},
        expect=404,
    )
    a.post('verifications', action='inspect', passed=True, after_id=receipt['after_id'], expect=409, **related)
    failed = a.post('verifications', action='inspect', after_id=after(a, mid, event), passed=False, **related)
    case.assertEqual(failed['status'], 'returned')
    b.post(
        'verifications', 1, action='reinspect', after_id=after(a, mid, event), passed=True, expect=409, **related
    )
    b.post('verifications', 1, action='rectify', after_id=failed['after_id'], expect=409, **related)
    a.post('verifications', 1, action='rectify', after_id=after(a, mid, event), **related)
    b.post('verifications', 2, action='reinspect', passed=True, after_id=after(a, mid, event), **related)
    a.post('verifications', 3, action='close', expect=403, error='AUTHORIZATION_INVALID', **related)
    scene.restart(closure=True)
    closed = scene.a.post('verifications', 3, action='close', **related)
    case.assertFalse(closed['independent_reviewer_verified'])
    case.assertEqual(closed['status'], 'closed')
    case.assertEqual(scene.b.call('verifications?id=' + event)['original_sha256'], photo['sha256'])
    TRACE.update(order=oid, verification=event, repair=child, attachment=attachment['id'])
    return attachment


def knowledge(case, scene, mid, decision, event):
    a, b = scene.a, scene.b
    query = 'answers?q=crackprotocol'
    draft = a.post(
        'materials',
        action='case',
        verification_id=event,
        title='合成裂缝核实',
        body='## 作业复检\ncrackprotocol 核对现场图和维修后图，再复核。',
        scope={'asset_ids': ['EX-CRACK']},
    )
    ref = draft['revision']
    a.post(
        'materials',
        1,
        action='case',
        verification_id=event,
        title='尝试跳过修订',
        scope={'all': True},
        body='重复登记',
        expect=409,
        error='REVISION_CONFLICT',
    )
    a.post(
        'materials',
        action='register',
        title='未核实案例',
        category='case',
        body='手录案例',
        scope={'all': True},
        expect=400,
    )
    guide = a.post(
        'materials',
        action='register',
        title='合成核对单',
        category='inspection',
        body='仅用于本机演练',
        scope={'asset_ids': ['EX-CRACK']},
    )
    case.assertEqual(b.call('materials?id=' + guide['id'])['governance']['status'], 'draft')
    case.assertEqual(draft['provenance']['original_id'], decision['evidence_id'])
    case.assertEqual(a.call(query)['excerpts'], [])
    a.call('/api/knowledge/lessons/' + draft['id'] + '/review', dict(action='approve'), 404)
    transition(scene, 'submit', ref)
    url = '/api/knowledge/documents/' + ref
    for op in ('verify', 'release', 'withdraw'):
        b.call(url + '/review', dict(action=op, reason='不允许', digest=draft['revision_digest']), 400)
    b.call(url + '/review', dict(action='approve', reason='合成审核通过', digest=draft['revision_digest']))
    case.assertEqual(a.call(query)['excerpts'], [])
    transition(scene, 'verify', ref)
    case.assertEqual(a.call(query)['excerpts'], [])
    transition(scene, 'release', ref)
    answers = b.call(query)
    case.assertEqual(answers['generation'], 'unavailable')
    (chunk,) = answers['excerpts']
    case.assertEqual(answers['reinspection_references'], [chunk['id']])
    cite = dict(
        action='link',
        target_type='assessment',
        target_id=decision['id'],
        target_version=decision['version'],
        chunk_id=chunk['id'],
        revision_digest=chunk['revision_digest'],
        reason='选取核对段落',
    )
    linked = a.post('citations', **cite)
    order = a.call(
        '/api/work-orders',
        dict(
            action_id=uid(),
            title='核对已发布依据',
            requirements='对照第1段',
            owner_role='演练席',
            relation='supplement',
            reason='补充检查',
            related_incident_id=event,
        ),
        201,
    )
    target = dict(cite, target_type='order', target_id=order['order_id'], target_version=order['version'])
    a.post('citations', **dict(target, target_version=2), expect=409, error='REVISION_CONFLICT')
    cited_order = b.post('citations', **target)
    case.assertEqual(cited_order['citation']['id'], chunk['id'])
    case.assertEqual(a.call('citations?business_id=' + order['order_id'])['items'], [cited_order])
    order_action(a, order['order_id'], 'reject', 1)
    b.post('citations', **dict(target, target_version=2), expect=409)
    b.post('citations', **dict(target, target_id=TRACE['order'], target_version=7), expect=409)
    case.assertEqual(b.call('citations?id=' + linked['id'])['citation']['text'], chunk['text'])
    original = a.upload(mid, 'EX-CRACK', 'attachment', 'notes.md', b'## Updated\ncontrolled field note')
    next_doc = a.post(
        'materials',
        1,
        id=draft['id'],
        action='revise',
        file_id=original['id'],
        title='更新演练版',
        scope={'asset_ids': ['EX-CRACK']},
        reason='补充适用情况',
    )
    case.assertEqual(len(b.call('materials?id=' + next_doc['id'])['history']), 2)
    case.assertEqual(b.call('materials?id=' + draft['id'] + '&version=1')['governance']['status'], 'released')
    TRACE.update(experience=ref, paragraph=chunk['id'], citation=linked['id'])
    from backend_next_graph import exercise

    fork = exercise(case, scene, decision, linked)
    a, b = scene.a, scene.b
    transition(scene, 'withdraw', ref)
    a.post('runs', expect=409, error='REVIEW_CONFLICT', **fork)
    case.assertEqual(a.call(query)['excerpts'], [])
    b.post('citations', expect=409, error='REVIEW_CONFLICT', **cite)
