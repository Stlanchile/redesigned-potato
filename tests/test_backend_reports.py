"""Missing checks stay missing on the closed round. A new edition can cite reinspection."""

from unittest import TestCase

from backend_next_support import Scene, uid, wait

from roadwatch_time import utc_now


def follow(seat, mid, fid, action, **kwargs):
    state = seat.call('/api/missions/' + mid)
    return seat.call(
        '/api/missions/follow-ups',
        dict(
            mission_id=mid,
            expected_revision=state['revision'],
            action_id=uid(),
            action=action,
            follow_up_id=fid,
            **kwargs,
        ),
    )


class Reports(TestCase):
    def test_B05(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        mid = a.create()
        a.mission(mid, 'activate')
        for point in ['EX-ROAD', 'EX-CRACK', 'EX-CABINET', 'EX-STEP']:
            a.mission(
                mid,
                resource='observations',
                observed_at=utc_now(),
                target_id=point,
                result='normal',
                evidence_ids=[],
                note='人工观察，材料待补',
            )
        closing = a.mission(mid, 'close', reason='未到环境点')
        summary = b.call('checks?mission_id=' + mid)
        self.assertEqual((summary['completed'], summary['coverage']['missed']), (0, 1))
        self.assertEqual(len(set(summary['follow_ups'].values())), 7)
        fid = summary['follow_ups']['road']
        original = b.call('/api/missions/' + mid + '/report')
        self.assertEqual(original['sha256'], closing['report_sha256'])
        self.assertEqual(len(original['snapshot']['follow_ups']), 7)
        doc = a.post('reports', action='create', mission_id=mid, title='缺项报告')
        self.assertEqual(doc['missed_targets'], ['EX-ENV'])
        for action in ('submit', 'return', 'revise', 'submit', 'approve', 'archive'):
            doc = b.post('reports', doc['version'], action=action, id=doc['id'], reason='按缺项登记')
        b.post('reports', doc['version'], action='revise', id=doc['id'], reason='尝试修改归档', expect=409)
        second = a.create()
        follow(b, second, fid, 'associate')
        a.mission(second, 'activate')
        wait(lambda: utc_now() > original['snapshot']['generated_at'])
        oid = a.mission(
            second,
            resource='observations',
            observed_at=utc_now(),
            target_id='EX-ROAD',
            result='normal',
            note='复查绕行',
            evidence_ids=[],
        )['observation_id']
        data = dict(
            mission_id=second,
            observation_id=oid,
            code='road',
            conclusion='已核实',
            facts=dict(obstacle='入口', response='detour', result='已绕行'),
        )
        a.post('checks', **data)
        b.post('checks', 1, expect=400, **data)
        revised = a.post('checks', 1, reason='补全绕行方向', **(data | {'conclusion': '向右绕行'}))
        self.assertEqual(revised['version'], 2)
        follow(b, second, fid, 'review', observation_id=oid, outcome='绕行结果符合预期')
        a.mission(second, 'close', reason='仅复查通行')
        new = a.post(
            'reports',
            action='create',
            mission_id=mid,
            title='补充复检',
            previous=doc['id'],
            reason='关联后续任务',
            follow_up_mission_id=second,
        )
        self.assertEqual(new['checks']['completed'], 0)
        self.assertEqual(new['checks']['follow_up']['combined_completed'], 1)
        self.assertNotIn('road', new['checks']['follow_up']['remaining'])
        self.assertEqual(b.call('reports?mission_id=' + mid)['total'], 2)
        self.assertEqual(b.call('/api/missions/' + mid + '/report'), original)
        self.assertEqual(a.call('reports/export?id=' + doc['id']), doc)
        legacy = a.call(
            '/api/missions',
            dict(
                title='单点',
                mode='exercise',
                action_id=uid(),
                expected_revision=0,
                targets=[dict(target_id='P04-SENSOR', requirement='巡检')],
            ),
            201,
        )['mission_id']
        a.mission(legacy, 'activate')
        b.mission(
            legacy,
            resource='observations',
            observed_at=utc_now(),
            target_id='P04-SENSOR',
            result='normal',
            evidence_ids=[],
            note='旧入口',
        )
        b.mission(legacy, 'close')
        self.assertEqual(a.call('/api/missions/' + legacy + '/report')['snapshot']['follow_ups'], [])
        b.call('checks?mission_id=' + legacy, status=409)
