import csv
import json
from copy import deepcopy
from io import StringIO
from pathlib import Path
from threading import Event
from unittest import TestCase

from backend_next_support import TERMINAL, Scene, uid, wait

from roadwatch_time import utc_now


class TelemetryExercise(TestCase):
    def prepare(self):
        use_bridge = (Path(__file__).resolve().parents[1] / 'fusion01/bridge.py').is_file()
        scene = Scene(self, use_bridge=use_bridge)
        mid = scene.a.create()
        scene.a.mission(mid, 'activate')
        binding = scene.a.bind(mid)
        scene.send(mid)
        return scene, mid, binding

    def test_B02(self):
        scene, first, binding = self.prepare()
        a, b = scene.a, scene.b
        other = b.create()
        b.mission(other, 'activate')
        b.post(
            'bindings',
            action='bind',
            source_id=TERMINAL,
            generation='exercise-1',
            mission_id=other,
            target_id='EX-ENV',
            expect=409,
        )
        thread = scene.server.telemetry.thread
        scene.send(first, flags=['gas'], gas=True, sound=True)
        scene.send(first)
        old = a.call('alarms?mission_id=' + first)
        scene.source.hold = hold = (Event(), Event())
        self.assertTrue(hold[0].wait(3))
        a.post('bindings', 1, action='unbind', id=binding['id'])
        b.bind(other)
        hold[1].set()
        wait(
            lambda: any(
                f['outcome'] == 'switch_pending'
                for f in a.call('alarms?frames=true&mission_id=' + other)['frames']['items']
            )
        )
        scene.send(other)
        second = scene.send(other, flags=['smoke'], sound=True)
        self.assertEqual(second['confirmed_count'], 1)
        self.assertEqual(old, b.call('alarms?mission_id=' + first))
        self.assertEqual(a.call('/api/missions/' + first)['revision'], 2)
        self.assertIs(scene.server.telemetry.thread, thread)
        b.mission(other, 'close', reason='未完成，转复检')
        wait(lambda: b.call('bindings?mission_id=' + other)['items'][0]['status'] == 'ended')
        self.assertEqual(b.call('alarms?mission_id=' + other)['confirmed_count'], 1)

    def test_B03(self):
        scene, mid, binding = self.prepare()
        a = scene.a
        a.post(
            'bindings',
            action='bind',
            source_id='missing',
            generation='exercise-1',
            mission_id=mid,
            target_id='EX-ENV',
            expect=400,
        )
        gas = scene.send(mid, flags=['gas'])
        self.assertEqual(len(gas['events']), 1)
        self.assertFalse(gas['buzzers'])
        ringing = scene.send(mid, flags=['gas'], gas=True, sound=True)
        self.assertEqual(len(ringing['alert_ids']), 3)
        scene.send(mid, gas=True, sound=True)
        fault = scene.send(mid, fault=True, flags=['fault'])
        self.assertIsNone(fault['events'][0]['cleared_at'])
        self.assertIsNone(fault['buzzers'][0]['stopped_at'])
        scene.source.frame = None
        wait(lambda: scene.a.call('/api/telemetry/latest')['link'] != 'connected')
        self.assertIsNone(scene.b.call('alarms?mission_id=' + mid)['buzzers'][0]['stopped_at'])
        self.assertEqual(scene.send(mid, gas=True, sound=True)['confirmed_count'], 1)
        stopped = scene.send(mid, centered=False)
        self.assertTrue(stopped['buzzers'][0]['stopped_at'])
        self.assertIsNone(stopped['buzzers'][0]['centered_at'])
        self.assertTrue(scene.send(mid)['buzzers'][0]['centered_at'])
        low = scene.send(mid, flags=['low'], low=True, sound=True, extra={'event_id': 'upstream-A'})
        self.assertEqual(low['confirmed_count'], 2)
        self.assertEqual(low['events'][-1]['threshold_samples']['o2']['value'], 18.6)
        scene.send(mid)
        again = scene.send(mid, flags=['low'], low=True, sound=True, extra={'event_id': 'upstream-A'})
        self.assertEqual(again['confirmed_count'], 2)
        self.assertEqual(again['buzzers'][-1]['status'], 'pending_review')
        gas_csv = a.call('gas.csv?mission_id=' + mid + '&source_id=' + TERMINAL, raw=True)
        rows = list(csv.DictReader(StringIO(gas_csv.decode())))
        self.assertEqual({row['channel'] for row in rows}, {'ch4', 'h2s', 'o2', 'co'})
        self.assertTrue(any(row['gap'] and not row['synthetic'] for row in rows))
        self.assertTrue(any(row['channel'] == 'o2' and row['exceeded'] == 'True' for row in rows))
        self.assertFalse(any(row['manual'] or row['measured'] for row in rows))
        note = a.upload(
            mid,
            'EX-ENV',
            'reading',
            'manual.json',
            json.dumps(dict(channel='o2', value=20.4, unit='%VOL')).encode(),
            origin='manual',
        )
        mixed = scene.b.call('gas.csv?mission_id=' + mid + '&source_id=' + TERMINAL, raw=True)
        (manual,) = [row for row in csv.DictReader(StringIO(mixed.decode())) if row['manual']]
        self.assertEqual((manual['record_id'], manual['manual'], manual['origin']), (note['id'], '20.4', 'manual'))
        self.assertFalse(manual['exceeded'] or manual['synthetic'] or manual['measured'])
        self.assertEqual(
            a.call('alarms?mission_id=' + mid + '&target_id=EX-STEP&frames=true')['frames']['total'], 0
        )
        channels = a.call('timeline?mission_id=' + mid + '&kind=channel_alert')['items']
        old = a.call('/api/telemetry/alerts')['items']
        self.assertCountEqual([r['id'] for r in channels], [r['alert_id'] for r in old])
        self.assertCountEqual([r['channel'] for r in channels], ['ch4', 'co', 'h2s', 'o2', 'o2'])

    def test_restarted_without_observed_rising_edge(self):
        scene, mid, _ = self.prepare()
        scene.restart()
        first = scene.send(mid, flags=['smoke'], sound=True)
        self.assertEqual(first['confirmed_count'], 0)
        self.assertEqual(first['buzzers'][0]['status'], 'pending_review')
        scene.send(mid)
        second = scene.send(mid, flags=['smoke'], sound=True)
        self.assertEqual(second['confirmed_count'], 1)

    def test_conflict_retracts_confirmation_but_keeps_the_audit(self):
        scene, mid, _ = self.prepare()
        a = scene.a
        scene.send(mid, flags=['gas'], gas=True, sound=True)
        replay = deepcopy(scene.source.frame)
        result = scene.send(mid)
        self.assertEqual(result['confirmed_count'], 1)
        oid = a.mission(
            mid,
            resource='observations',
            target_id='EX-ENV',
            note='四路核对',
            result='normal',
            evidence_ids=[],
            observed_at=utc_now(),
        )['observation_id']
        saved = a.post(
            'checks',
            mission_id=mid,
            code='gas',
            observation_id=oid,
            conclusion='初次核验',
            facts=dict(event_id=result['events'][0]['id'], buzzer_id=result['buzzers'][0]['id']),
        )
        self.assertEqual(a.call('overview')['checks']['count'], 1)
        replay['gas']['readings']['co']['value'] = 29
        scene.source.frame = replay
        wait(lambda: scene.a.call('alarms?mission_id=' + mid)['confirmed_count'] == 0)
        for seat in (scene.a, scene.b):
            status = seat.call('overview')
            self.assertEqual(status['telemetry']['confirmed_buzzers'], 0)
            self.assertEqual(status['telemetry']['pending_buzzers'], 1)
            self.assertEqual(status['checks']['count'], 0)
            summary = seat.call('checks?mission_id=' + mid)
            self.assertIn('gas', summary['missing'])
            self.assertEqual(next(i for i in summary['items'] if i['code'] == 'gas')['selection'], saved)
        scene.restart()
        (buzzer,) = scene.b.call('alarms?mission_id=' + mid)['buzzers']
        self.assertEqual(buzzer['deviation'], 'evidence_conflict')
        self.assertEqual(buzzer['id'], result['buzzers'][0]['id'])
        raw = scene.b.call('gas.csv?mission_id=' + mid + '&source_id=' + TERMINAL, raw=True)
        self.assertTrue(
            any(r['gap'] == 'conflict' and not r['exceeded'] for r in csv.DictReader(StringIO(raw.decode())))
        )

    def test_B04(self):
        scene, mid, binding = self.prepare()
        alarms = scene.sequence(mid)
        self.assertEqual(len(scene.b.call('/api/telemetry/alerts')['items']), 5)
        self.assertEqual(alarms['events'][1]['peak_c'], 45.1)
        self.assertIsNone(alarms['events'][1]['peak_xy'])
        scene.restart()
        wait(lambda: scene.a.call('/api/telemetry/latest')['link'] == 'connected')
        self.assertEqual(scene.b.call('alarms?mission_id=' + mid)['buzzers'], alarms['buzzers'])
        old = scene.source.frame
        scene.send(mid)
        before = scene.source.calls
        scene.source.frame = old
        wait(lambda: scene.source.calls > before + 1)
        self.assertEqual(scene.b.call('alarms?mission_id=' + mid)['confirmed_count'], 2)
        self.assertEqual(scene.b.call('timeline?kind=thermal&mission_id=' + mid)['items'][0]['kind'], 'thermal')

    def test_review_at_dynamically_bound_target(self):
        scene, mid, _ = self.prepare()
        a = scene.a
        alarm = scene.send(mid, flags=['gas'], gas=True, sound=True)
        item = a.call('/api/telemetry/alerts?alert_id=' + alarm['alert_ids'][0])['items'][0]
        photo = a.mission(mid, resource='captures', target_id='EX-ENV')
        at = utc_now()
        oid = a.mission(
            mid,
            resource='observations',
            target_id='EX-ENV',
            note='现场核对演练',
            result='abnormal',
            category='environment_anomaly',
            evidence_ids=[photo['evidence_id']],
            observed_at=at,
        )
        inc = a.mission(
            mid, resource='incidents', observation_id=oid['observation_id'], evidence_id=photo['evidence_id']
        )
        link = dict(
            mission_id=mid,
            mode='exercise',
            target_id='EX-ENV',
            incident_id=inc['event_id'],
            observation_id=oid['observation_id'],
            evidence_id=photo['evidence_id'],
            observed_at=at,
        )
        path = '/api/telemetry/alerts/' + item['alert_id'] + '/reviews'
        record = dict(
            action='link', action_id=uid(), expected_version=item['version'], note='同源同轮核对', association=link
        )
        saved = a.call(path, record)
        self.assertEqual(saved['association']['sha256'], photo['sha256'])
        self.assertEqual(scene.b.call(path, record), saved)
