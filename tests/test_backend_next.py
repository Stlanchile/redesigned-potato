"""B01–B12 real HTTP acceptance. Only upstream fixtures and failure injection bypass HTTP."""

import json
import unittest
from datetime import datetime, timedelta

from backend_next_case import field_work, knowledge
from backend_next_support import TRACE, Scene, reviewed, uid

from roadwatch_time import utc_now


class Competition(unittest.TestCase):
    def test_competition(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        mid = a.create()
        self.assertEqual(b.call('/api/missions/' + mid)['status'], 'planned')
        a.mission(mid, 'activate')
        binding = b.bind(mid)
        sequence = scene.sequence(mid)
        self.assertEqual(b.call('/api/missions/' + mid)['revision'], 2)
        observations, photos = {}, {}
        for point in ['EX-ROAD', 'EX-CRACK', 'EX-CABINET', 'EX-STEP', 'EX-ENV']:
            refs = []
            if point not in ('EX-ROAD', 'EX-STEP'):
                photos[point] = a.mission(mid, resource='captures', target_id=point)
                refs.append(photos[point]['evidence_id'])
            category = 'lining_crack' if point == 'EX-CRACK' else None
            obs = a.mission(
                mid,
                resource='observations',
                observed_at=utc_now(),
                target_id=point,
                result='abnormal' if category else 'normal',
                category=category,
                evidence_ids=refs,
                note='复核合成原件',
            )
            observations[point] = obs['observation_id']
        photo = photos['EX-CRACK']
        raw = b.call(photo['image_url'], raw=True)
        self.assertEqual(raw, scene.source.jpeg)
        detection = reviewed(a, mid, photo['evidence_id'])
        annotation = b.call('files?id=' + detection['annotation_id'])
        gas, heat, smoke = sequence['events']
        data = dict(
            coordinates='top-left-xy',
            unit='°C',
            sampled_at=heat['peak_at'],
            source_id=heat['source_id'],
            values=[[21.0] * 32 for _ in range(24)],
            reference_c=22,
        )
        data['values'][4][23] = 45.1
        matrix = a.upload(
            mid, 'EX-ENV', 'matrix', 'frame.json', json.dumps(data).encode(), sampled_at=heat['peak_at']
        )
        self.assertEqual(matrix['preview']['peak_xy'], [23, 4])
        self.assertEqual(matrix['sampled_at'], heat['peak_at'])
        adjacent = (datetime.fromisoformat(heat['peak_at']) - timedelta(microseconds=1)).isoformat()
        a.upload(
            mid, 'EX-ENV', 'matrix', 'wrong-time.json', json.dumps(data).encode(), sampled_at=adjacent, expect=400
        )
        other = a.upload(
            mid,
            'EX-ENV',
            'matrix',
            'other-frame.json',
            json.dumps(dict(data, sampled_at=adjacent)).encode(),
            sampled_at=adjacent,
        )
        a.post(
            'checks',
            mission_id=mid,
            code='heat',
            observation_id=observations['EX-ENV'],
            conclusion='核对整帧',
            facts=dict(event_id=heat['id'], evidence_id=photos['EX-ENV']['evidence_id'], matrix_id=other['id']),
            expect=409,
            error='EVIDENCE_CONFLICT',
        )
        stats = a.post('detections', action='create', mission_id=mid, input_id=matrix['id'], adapter='quality')
        self.assertEqual(stats['result']['peak_c'], 45.1)

        def check(code, point, **facts):
            return a.post(
                'checks',
                mission_id=mid,
                code=code,
                observation_id=observations[point],
                conclusion='已人工核对',
                facts=facts,
            )

        check('road', 'EX-ROAD', obstacle='锥桶在演练入口', response='detour', result='已通过')
        check(
            'crack', 'EX-CRACK', evidence_id=photo['evidence_id'], annotated_id=annotation['id'], review='裂缝复核'
        )
        check(
            'cabinet',
            'EX-CABINET',
            evidence_id=photos['EX-CABINET']['evidence_id'],
            meters=dict(
                temperature=dict(value=23, unit='°C'),
                voltage=dict(value=220, unit='V'),
                current=dict(value=3, unit='A'),
            ),
            lamps=dict(green='on', red='on', spare='off'),
            review='红灯亮，需排查',
        )
        check('steps', 'EX-STEP', control='模拟遥控', passage='through', parking='已停稳')
        check('gas', 'EX-ENV', event_id=gas['id'], buzzer_id=sequence['buzzers'][0]['id'])
        check(
            'heat',
            'EX-ENV',
            event_id=heat['id'],
            evidence_id=photos['EX-ENV']['evidence_id'],
            matrix_id=matrix['id'],
        )
        summary = b.call('checks?mission_id=' + mid)
        self.assertEqual(
            (summary['coverage']['covered'], summary['completed'], summary['missing']), (5, 6, ['smoke'])
        )
        check(
            'smoke',
            'EX-ENV',
            event_id=smoke['id'],
            evidence_id=photos['EX-ENV']['evidence_id'],
            buzzer_id=sequence['buzzers'][1]['id'],
        )
        self.assertEqual(b.call('checks?mission_id=' + mid)['completed'], 7)
        decision = a.post(
            'assessments',
            action='create',
            mission_id=mid,
            observation_id=observations['EX-CRACK'],
            evidence_id=photo['evidence_id'],
            risk_level='high',
            detection_ids=[detection['id']],
        )
        b.post('assessments', 1, id=decision['id'], action='submit', reason='证据齐全')
        confirm = dict(
            action_id=uid(),
            action='confirm',
            id=decision['id'],
            reason='已核对原件与复核记录',
            expected_version=2,
            expected_revision=b.call('/api/missions/' + mid)['revision'],
        )
        inc = a.call('assessments', confirm)
        self.assertEqual(b.call('assessments', confirm), inc)
        self.assertEqual(len(b.call('/api/missions/' + mid)['incidents']), 1)
        order = b.call(
            '/api/work-orders',
            dict(
                action_id=uid(),
                title='核对裂缝',
                requirements='回读原件',
                owner_role='演练席',
                relation='supplement',
                reason='协作',
                related_incident_id=inc['event_id'],
            ),
            201,
        )
        b.post('bindings', binding['version'], action='unbind', id=binding['id'])
        closing = a.mission(mid, 'close')
        doc = a.post('reports', action='create', mission_id=mid, title='五区七项')
        for action in ('submit', 'return', 'revise', 'submit', 'approve', 'archive'):
            doc = b.post('reports', doc['version'], action=action, id=doc['id'], reason='核对材料和结论')
        self.assertEqual(
            [r['action'] for r in doc['snapshot']['review_history']],
            ['create', 'submit', 'return', 'revise', 'submit', 'approve'],
        )
        self.assertEqual(doc['snapshot']['orders'][0]['order_id'], order['order_id'])
        attachment = field_work(self, scene, mid, inc['event_id'], order['order_id'], photo)
        knowledge(self, scene, mid, inc, inc['event_id'])
        scene.restart()
        for seat in (scene.a, scene.b):
            self.assertEqual(seat.call('reports/export?id=' + doc['id']), doc)
            saved = seat.call('assessments?id=' + decision['id'])
            self.assertEqual([v['status'] for v in saved['history']], ['draft', 'submitted', 'confirmed'])
            self.assertEqual((saved['event_id'], saved['evidence_id']), (inc['event_id'], photo['evidence_id']))
            self.assertEqual(seat.call('assessments?mission_id=' + mid)['total'], 1)
            orders = seat.call('reports?id=' + doc['id'])['current_orders']
            self.assertEqual(next(r for r in orders if r['order_id'] == order['order_id'])['status'], 'resolved')
            self.assertEqual(seat.call(attachment['download_url'], raw=True), b'fixture-only')
            self.assertEqual(seat.call('/api/work-orders/' + order['order_id'])['version'], 7)
            self.assertEqual(seat.call('materials?id=' + TRACE['experience'].split('@')[0])['version'], 2)
            self.assertEqual(seat.call('/api/missions/' + mid + '/report')['sha256'], closing['report_sha256'])
            self.assertEqual(seat.call('alarms?mission_id=' + mid)['confirmed_count'], 2)
            self.assertEqual(seat.call(photo['image_url'], raw=True), raw)
        from test_backend_overview import compare

        for seat in (scene.a, scene.b):
            totals = compare(self, seat)
            self.assertEqual(totals['checks']['count'], 7)
            self.assertEqual(totals['telemetry']['confirmed_buzzers'], 2)
            self.assertEqual(totals['telemetry']['channel_alerts'], 5)
            self.assertEqual(totals['site_status'], {'closed': 1})
            self.assertEqual(totals['orders']['duration_count'], 2)
            self.assertEqual(totals['risk'], {'high': 1})
            self.assertEqual(
                totals['storage']['distinct_bytes'],
                seat.call('files?mission_id=' + mid)['storage']['distinct_bytes'],
            )
        TRACE.update(
            mission=mid,
            binding=binding['id'],
            matrix=matrix['id'],
            annotation=annotation['id'],
            alarm_events=[s['id'] for s in sequence['events']],
            evidence=photo['evidence_id'],
            observation=observations['EX-CRACK'],
            channel_alerts=sequence['alert_ids'],
            buzzers=[s['id'] for s in sequence['buzzers']],
            detection=detection['id'],
            assessment=decision['id'],
            event=inc['event_id'],
            order=order['order_id'],
            report=doc['id'],
            mission_sha256=closing['report_sha256'],
            report_sha256=doc['sha256'],
        )
        print('TRACE', json.dumps(TRACE))
