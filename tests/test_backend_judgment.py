from unittest import TestCase

from backend_next_support import Scene, reviewed

from roadwatch_time import utc_now


class Decisions(TestCase):
    def setUp(self):
        self.scene = Scene(self)
        self.a, self.b = self.scene.a, self.scene.b
        self.mid = self.a.create()
        self.a.mission(self.mid, 'activate')
        self.point = 'EX-CRACK'
        self.photo = self.a.mission(self.mid, resource='captures', target_id=self.point)
        self.eid = self.photo['evidence_id']
        self.obs = self.observe([self.eid])
        self.spec = dict(mission_id=self.mid, evidence_id=self.eid, observation_id=self.obs, risk_level='medium')

    def observe(self, photos):
        return self.a.mission(
            self.mid,
            resource='observations',
            target_id=self.point,
            observed_at=utc_now(),
            result='abnormal',
            category='lining_crack',
            evidence_ids=photos,
            note='人工观察，未提交模型信息',
        )['observation_id']

    def test_B07(self):
        a = self.a
        job = reviewed(a, self.mid, self.eid)
        history = self.b.call('detections?id=' + job['id'])['history']
        self.assertEqual(history[1]['result']['meters'][0]['value'], 220)
        self.assertEqual(history[2]['human_result']['boxes'][0]['bbox'][0], 8)
        self.assertEqual(self.b.call('detections?meter_id=V1&target_id=' + self.point)['items'][0]['value'], 221)
        self.assertEqual(a.call('timeline?kind=meters')['items'][0]['preview'][0]['value'], 221)
        self.assertEqual(a.call('files?kind=lamps')['items'][0]['detection_id'], job['id'])
        patch = [dict(group='priority', dimension='business', level='high', reason='演练占道')]
        item = a.post('assessments', action='create', adjustments=patch, detection_ids=[job['id']], **self.spec)
        self.assertEqual(len(item['risk']), 6)
        self.assertEqual(len(item['priority']), 6)
        self.assertIsNone(item['priority']['business']['before'])
        self.assertIsNone(item['score'])
        self.assertIsNone(item['priority_score'])
        self.assertIsNone(item['risk']['people']['level'])
        a.post('assessments', 1, action='submit', id=item['id'], reason='核对完成')
        a.post('assessments', 2, action='return', id=item['id'], reason='补充')
        a.post('assessments', 3, action='revise', id=item['id'], reason='复核', **self.spec)
        a.post('assessments', 4, action='submit', id=item['id'], reason='重新提交')
        a.post('assessments', 5, action='confirm', id=item['id'], reason='确认', expected_revision=1, expect=409)
        # The existing UI wins the race. A second channel links that same event.
        legacy = a.mission(
            self.mid, resource='incidents', observation_id=self.obs, evidence_id=self.eid, risk_level='medium'
        )
        result = self.b.post(
            'assessments', 5, action='confirm', id=item['id'], reason='确认', expected_revision=legacy['revision']
        )
        self.assertTrue(result['linked_existing'])
        self.assertEqual(result['event_id'], legacy['event_id'])
        self.assertEqual(len(a.call('/api/missions/' + self.mid)['incidents']), 1)
        self.assertEqual(
            a.post('assessments', 6, action='invalidate', id=item['id'], reason='更正')['status'], 'invalidated'
        )

    def test_missing_cross_mission_and_conflicting_input(self):
        a = self.a
        missing = self.observe([])
        draft = a.post('assessments', action='create', mission_id=self.mid, observation_id=missing)
        a.post(
            'assessments',
            1,
            id=draft['id'],
            action='submit',
            reason='资料未齐',
            expect=409,
            error='ASSESSMENT_BLOCKED',
        )
        a.post('assessments', 1, id=draft['id'], action='supplement', reason='补抓拍')
        a.post('assessments', action='create', expect=409, **(self.spec | dict(observation_id=missing)))
        other = a.create()
        a.mission(other, 'activate')
        a.post('assessments', action='create', expect=404, **(self.spec | dict(mission_id=other)))
        blocked = a.post('assessments', action='create', **self.spec)
        a.post('assessments', 1, action='submit', id=blocked['id'], reason='核对')
        a.mission(
            self.mid,
            resource='observations',
            target_id=self.point,
            observed_at=utc_now(),
            result='normal',
            supersedes=self.obs,
            note='更正',
        )
        a.post(
            'assessments', 2, action='confirm', id=blocked['id'], expected_revision=6, reason='重复', expect=404
        )
        self.assertEqual(a.call('/api/missions/' + self.mid)['incidents'], [])

    def test_paired_offline_evaluation_and_explicit_model_failure(self):
        a, mid = self.a, self.mid
        batch = a.post(
            'detections',
            action='batch',
            items=[dict(mission_id=mid, input_id=self.eid, adapter=k) for k in ['quality', 'model', 'fixture']],
        )
        self.assertEqual(batch['failed'], 1)
        quality, failed, single = batch['items']
        self.assertEqual(failed['error'], 'MODEL_UNAVAILABLE')
        self.assertTrue(single['simulated'])
        self.assertIn('edge_variance', quality['after'])
        retry = a.post('detections', 1, action='retry', adapter='structured', id=failed['id'])
        self.assertEqual(retry['status'], 'awaiting_results')
        self.assertFalse(retry['error'] or retry['retryable'])
        a.post(
            'detections',
            2,
            action='receive',
            id=failed['id'],
            model_version='v1',
            parameters={},
            input_sha256=self.photo['sha256'],
            result=dict(coordinates='pixel-xywh', boxes=[dict(label='a', confidence=2, bbox=[0, 0, 500, 4])]),
            expect=400,
        )
        enhanced = a.post(
            'detections',
            action='create',
            mission_id=mid,
            input_id=self.eid,
            adapter='fixture',
            enhanced_id=quality['output_id'],
        )
        case = dict(site_id='site-1', truth=False, single=single['id'], enhanced=enhanced['id'])
        metrics = a.post('evaluate', label='synthetic', cases=[case], annotation_set='small-v1')
        self.assertEqual(metrics['n'], 1)
        for result in metrics['counts'].values():
            self.assertEqual((result['fp'], result['fn'], result['recall']), (1, 0, None))
        a.post('evaluate', label='synthetic', cases=[case, case], annotation_set='small-v1', expect=400)
        self.assertEqual(self.b.call('evaluate?id=' + metrics['id'])['cases'], metrics['cases'])
        self.assertEqual(a.call(self.photo['image_url'], raw=True), self.scene.source.jpeg)
