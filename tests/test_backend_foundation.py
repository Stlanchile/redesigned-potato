import json
from concurrent.futures import ThreadPoolExecutor
from unittest import TestCase
from unittest.mock import patch

from backend_next_support import TERMINAL, Scene, uid, wait
from http_support import request

from roadwatch_time import utc_now


class Foundation(TestCase):
    def test_B01(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        self.assertEqual(a.call('/api/missions')['missions'], [])
        self.assertEqual(a.call('plans')['total'], 0)
        catalog = a.call('catalog')
        self.assertEqual(len(catalog['mappings']), 10)
        self.assertTrue(all(i['status'] == 'unmapped' for i in catalog['mappings']))
        self.assertEqual(a.call('catalog?target_id=P03')['items'][0]['name'], '排水设施')
        self.assertEqual(len(a.call('catalog?terminal_id=' + TERMINAL)['items']), 5)
        plan = a.plan()
        with ThreadPoolExecutor(2) as group:
            one, two = list(group.map(lambda seat: seat.post('schedule', 1, id=plan['id']), [a, b]))
        self.assertEqual(one['instances'], two['instances'])
        (mid,) = [i['mission_id'] for i in one['instances']]
        scene.restart()
        a = scene.a
        self.assertEqual(len(a.post('schedule', 1, id=plan['id'])['instances']), 1)
        a.mission(mid, 'activate')
        self.assertEqual(a.call('dispatches')['total'], 0)
        body = dict(action='send', mission_id=mid, terminal_id=TERMINAL, timeout_seconds=1)
        a.post('dispatches', expect=409, **body)
        a.post('dispatches', action='online', terminal_id=TERMINAL)
        key = uid()
        sent = a.post('dispatches', action_id=key, **body)
        self.assertEqual(a.post('dispatches', action_id=key, **body), sent)
        another = a.create()
        a.mission(another, 'activate')
        a.post('dispatches', expect=409, **(body | {'mission_id': another}))

        def latest():
            return a.call('dispatches?id=' + sent['id'])

        wait(lambda: latest()['status'] == 'timeout')
        late = a.post('dispatches', 2, id=sent['id'], action='acknowledge')
        self.assertEqual((late['status'], late['action']), ('timeout', 'late'))
        a.post('dispatches', expect=409, **body)
        sent = a.post('dispatches', action='send', mission_id=another, terminal_id=TERMINAL)
        a.post('dispatches', 1, id=sent['id'], action='acknowledge')
        a.post('dispatches', 2, id=sent['id'], action='progress', progress=40)
        a.post('dispatches', 3, id=sent['id'], action='progress', progress=39, expect=400)
        done = a.post('dispatches', 3, id=sent['id'], action='complete')
        self.assertEqual(done['progress'], 100)
        for action in ('cancel', 'fail'):
            mission = a.create()
            a.mission(mission, 'activate')
            dispatch = a.post('dispatches', action='send', mission_id=mission, terminal_id=TERMINAL)
            ended = a.post('dispatches', 1, id=dispatch['id'], action=action, note='人工测试')
            self.assertEqual(ended['status'], 'cancelled' if action == 'cancel' else 'failed')

    def test_calendar_and_pause(self):
        scene = Scene(self)
        a = scene.a

        def clock(instant):
            return patch('roadwatch_app.candidate.utc_now', return_value=instant + 'T02:00:00.000Z')

        with clock('2032-03-31'):
            month = a.plan(start='2032-01-31T10:00:00+08:00', frequency='monthly')
            instances = a.post('schedule', 1, id=month['id'])['instances']
            self.assertEqual([i['due_at'][:10] for i in instances], ['2032-01-31', '2032-02-29', '2032-03-31'])
            a.post('plans', 1, id=month['id'], action='pause')
        with clock('2032-05-31'):
            a.post('plans', 2, id=month['id'], action='resume')
            self.assertEqual(len(a.post('schedule', 3, id=month['id'])['instances']), 3)
            a.post(
                'plans',
                3,
                id=month['id'],
                action='revise',
                template='exercise-five-v1',
                category='special',
                title='未来周期',
                terminal_id=TERMINAL,
                frequency='monthly',
                start='2032-01-31T02:00:00Z',
            )
        with clock('2032-06-30'):
            instances = a.post('schedule', 4, id=month['id'])['instances']
            self.assertEqual([i['plan']['version'] for i in instances], [1, 1, 1, 4])
            self.assertEqual(instances[-1]['due_at'][:10], '2032-06-30')
            for frequency, count in [('weekly', 2), ('daily', 10)]:
                plan = a.plan(
                    start='2032-06-01T02:00:00Z',
                    end='2032-06-10T02:00:00Z',
                    frequency=frequency,
                    template='tuanshan-v1',
                    targets=[dict(target_id='P04-SENSOR', requirement='读数')],
                )
                self.assertEqual(len(a.post('schedule', 1, id=plan['id'])['instances']), count)
        # An untriggered instance is also created by the server worker.
        future = a.plan()
        wait(lambda: a.call('plans?id=' + future['id'])['instances'])

    def test_B06(self):
        scene = Scene(self)
        a = scene.a
        mid = a.create()
        a.mission(mid, 'activate')
        point = 'EX-CRACK'
        capture = a.mission(mid, resource='captures', target_id=point)
        raw = a.call(capture['image_url'], raw=True)
        oid = a.mission(
            mid,
            resource='observations',
            target_id=point,
            observed_at=utc_now(),
            note='初核',
            result='normal',
            evidence_ids=[capture['evidence_id']],
        )['observation_id']
        a.mission(
            mid,
            resource='observations',
            target_id=point,
            observed_at=utc_now(),
            note='更正说明',
            result='normal',
            supersedes=oid,
        )
        derived = a.upload(
            mid,
            point,
            'annotated',
            'derived.jpeg',
            raw,
            parent_id=capture['evidence_id'],
            processing_version='review-v1',
        )
        entry = a.upload(mid, point, 'image', 'manual.jpg', raw, chainage_m=80.5)
        at_point = a.call('files?mission_id=' + mid + '&min_m=80&max_m=81')
        self.assertEqual([i['id'] for i in at_point['items']], [entry['id']])
        a.call('files?id=' + entry['id'] + '&target_id=EX-ENV', status=404)
        a.call('files?id=' + entry['id'] + '&min_m=90', status=404)
        a.upload(mid, point, 'image', 'bad-location.jpg', raw, chainage_m=-1, expect=400)
        self.assertEqual(a.call(derived['download_url'], raw=True), raw)
        self.assertEqual(a.call(capture['image_url'], raw=True), raw)
        page = a.call('files?mission_id=' + mid + '&limit=2')
        self.assertEqual((page['total'], page['next_offset'], page['storage']['distinct_contents']), (3, 2, 1))
        self.assertFalse(derived['original_eligible'])
        self.assertEqual(request(scene.server, 'GET', derived['download_url'])[0], 403)
        other = a.create()
        a.call(derived['download_url'] + '&mission_id=' + other, status=404)
        a.upload(
            other,
            point,
            'annotated',
            'bad.png',
            raw,
            parent_id=capture['evidence_id'],
            processing_version='v1',
            expect=404,
        )
        a.upload(mid, point, 'image', 'wrong.png', raw, expect=400)
        a.upload(mid, point, 'image', '../a.jpg', raw, expect=400)
        a.upload(mid, point, 'attachment', 'bad.txt', b'x' * ((8 << 20) + 1), expect=413)
        a.upload(mid, point, 'matrix', 'fake.json', b'{}', expect=400)
        a.upload(mid, point, 'video', 'fake.mp4', b'fake', expect=400)
        a.upload(mid, point, 'image', 'bad.jpg', raw, sha256='0' * 64, expect=409)
        for fmt, cloud in [
            ('pcd', b'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA ascii\n1 2 3'),
            (
                'ply',
                b'ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3',
            ),
        ]:
            self.assertEqual(a.upload(mid, point, 'cloud', 'p.' + fmt, cloud)['preview']['points'], 1)
        for kind, meta in [
            ('map', dict(version='v1', frame='map', width=2, height=1, resolution_m=0.2, cells=[1, 2])),
            ('track', dict(map_version='v1', frame='map', poses=[dict(at=utc_now(), x_m=0.2, y_m=0.7)])),
            ('reading', dict(channel='o2', value=20.8, unit='%VOL')),
        ]:
            a.upload(mid, point, kind, 'sample.json', json.dumps(meta).encode())
        at = utc_now()
        missing = a.post(
            'files',
            action='missing',
            kind='attachment',
            mission_id=mid,
            target_id=point,
            sampled_at=at,
            name='after.txt',
            source_id=TERMINAL,
            origin='synthetic',
            reason='待上传',
        )
        retry = a.upload(
            mid,
            point,
            'attachment',
            'after.txt',
            b'ok',
            sampled_at=at,
            id=missing['id'],
            action='retry',
            expected_version=1,
        )
        self.assertEqual(scene.b.call(retry['download_url'], raw=True), b'ok')
        self.assertEqual(a.call('timeline?kind=track&mission_id=' + mid)['total'], 1)
        self.assertEqual(a.call('files?kind=cloud&mission_id=' + mid + '&device_id=' + TERMINAL)['total'], 2)
