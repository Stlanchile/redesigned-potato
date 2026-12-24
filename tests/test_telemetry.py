"""Synthetic acquisition clocks, episode transitions and durable operator decisions."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import timedelta
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from roadwatch_config import load
from roadwatch_evaluation.missions import Scenario
from roadwatch_telemetry.common import Problem
from roadwatch_telemetry.service import Telemetry
from roadwatch_telemetry.snapshot import MEASURING, STATUS, UNITS, current, instant, normalize, utc
from scripts.telemetry_fixture import sample

POINT = 'P04-SENSOR'


class TelemetryCase(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.scene = Scenario(self.root)
        self.now = instant(self.scene.now)
        self.settings = {'telemetry.enabled': True, 'telemetry.origin': 'synthetic',
                         'telemetry.source_id': 'fixture', 'telemetry.retention_days': 1}
        self.telemetry = None
        self.start()

    def start(self, **overrides):
        if self.telemetry:
            self.telemetry.close()
        settings = load(self.root, {}, self.settings | {'telemetry.'+k: v for k, v in overrides.items()})
        self.telemetry = app = Telemetry(settings, self.scene.store, lambda: self.now)
        self.addCleanup(app.close)
        self.store = app.store
        self.store.start()

    def advance(self, seconds):
        self.now += timedelta(seconds=seconds)
        self.scene.now = self.now.isoformat(timespec='milliseconds').replace('+00:00', 'Z')

    def ingest(self, payload, link='connected'):
        d = normalize(payload, self.now, self.telemetry.settings)
        self.store.record(d, link, self.now)
        return {k: current(v, self.now) for k, v in d['channels'].items()}

    def alerts(self, **params):
        return self.telemetry.queries.page('alerts', params)

    def history(self, key='co', **params):
        return self.telemetry.queries.page('history', dict(channel=key, **params))

    def action(self, item, action, aid, **values):
        data = dict(action_id=aid, action=action, **values)
        if action != 'lookup':
            data['expected_version'] = item['version']
        return self.telemetry.reviews.submit(item['alert_id'], data, lambda f, *args: f(*args))

    def reject(self, reason, func, *args, **kwargs):
        with self.assertRaises(Problem) as exc:
            func(*args, **kwargs)
        self.assertEqual(exc.exception.reason, reason)


class Samples(TelemetryCase):
    def test_t03_units_statuses_and_untrusted_hints(self):
        p = sample(self.now)
        original = deepcopy(p)
        p['images'].update(image='DO_NOT_STORE', time='DO_NOT_STORE')
        p['gas']['readings']['co']['message'] = '超限 http://127.0.0.1:8765/ DO_NOT_STORE'
        data = self.ingest(p)
        self.assertEqual({k: data[k]['unit'] for k in UNITS}, UNITS)
        self.assertEqual([data[k]['value'] for k in UNITS], [0, 20.9, 4, .25, 32.5])
        self.assertTrue(data['co']['hint'])
        self.assertEqual(self.alerts()['items'], [])
        self.assertNotIn('DO_NOT_STORE', json.dumps(data))
        self.assertEqual(data['thermal']['sampled_at'], utc(self.now - timedelta(milliseconds=100)))
        self.assertEqual(data['o2']['original_time'], original['gas']['time'])
        self.assertEqual(data['rgb2']['fps'], 10.1)
        self.assertTrue(data['rgb1']['available'])
        self.assertNotIn(b'DO_NOT_STORE', self.store.path.read_bytes())
        for state in (*STATUS, 'unknown(0xF0)', None, [], {}):
            with self.subTest(status=state):
                p['gas']['readings']['o2'].update(status=state, message='上游状态')
                row = normalize(p, self.now, self.telemetry.settings)['channels']['o2']
                accepted = isinstance(state, str) and state in MEASURING
                self.assertEqual(row['value'], 20.9 if accepted else None)
                self.assertEqual(row['module_status'], state if isinstance(state, str) and state in STATUS else 'unknown')
        for k in ('ch4', 'o2', 'co', 'h2s'):
            for unit in ('ppm' if k in ('ch4','o2') else '%VOL', '', None, ['ppm']):
                p = deepcopy(original)
                p['gas']['readings'][k]['unit'] = unit
                rows = normalize(p, self.now, self.telemetry.settings)['channels']
                self.assertEqual((rows[k]['quality'], rows[k]['value']), ('unit_mismatch', None))
                self.assertEqual(rows['thermal']['value'], 32.5)
        for value in (None, True, '', '-2', '1e9', 'NaN', float('inf'), [], {}, ' 4 ', 10**100):
            p = deepcopy(original)
            p['gas']['readings']['co']['value'] = value
            rows = normalize(p, self.now, self.telemetry.settings)['channels']
            self.assertIsNone(rows['co']['value'])
            self.assertFalse(current(rows['co'], self.now)['available'])
            self.assertEqual(rows['o2']['value'], 20.9)

    def test_t04_duplicate_restart_conflict_late_and_generation(self):
        p = sample(self.now)
        first = self.now
        for i in range(5):
            row = self.ingest(p)['co']
            self.assertEqual(row['received_at'], utc(first))
            self.assertEqual(row['age_seconds'], i)
            self.advance(1)
        self.assertEqual(len(self.history()['items']), 1)
        self.start()
        self.assertEqual(self.ingest(p)['co']['received_at'], utc(first))
        p['gas']['readings']['co']['value'] = '9'
        self.assertEqual(self.ingest(p)['co']['quality'], 'conflict')
        self.assertIsNone(self.ingest(sample(first))['co']['value'])
        old = [r for r in self.history()['items'] if r['kind'] == 'sample']
        self.assertEqual(len(old), 1)
        self.assertEqual(old[0]['sample']['quality'], 'conflict')
        newest = sample(self.now)
        self.assertEqual(self.ingest(newest)['co']['value'], 4)
        late = sample(self.now - timedelta(seconds=1))
        for _ in range(2):
            self.assertEqual(self.ingest(late)['co']['quality'], 'out_of_order')
        self.assertEqual(self.ingest(newest)['co']['value'], 4)
        self.start(generation='confirmed-2')
        self.assertEqual(self.history()['items'], [])
        self.assertEqual(self.ingest(late)['co']['value'], 4)
        self.start(origin='physical')
        self.assertEqual(self.history()['items'], [])
        self.start()
        self.assertEqual(self.ingest(late)['co']['quality'], 'out_of_order')

    def test_t04_new_ttl_frozen_frames_and_future_quarantine(self):
        original = sample(self.now)
        first = self.ingest(original)
        self.advance(1)
        self.assertEqual(self.ingest(original)['rgb1']['received_at'], first['rgb1']['received_at'])
        changed = deepcopy(original)
        changed['images']['fps']['rgb1'] = 1
        self.assertEqual(self.ingest(changed)['rgb1']['quality'], 'conflict')
        self.assertIsNone(self.ingest(original)['rgb1']['fps'])
        self.ingest(sample(self.now))
        self.assertEqual(self.ingest(original)['rgb2']['quality'], 'out_of_order')
        frozen = sample(self.now)
        before = self.ingest(frozen)['co']
        self.advance(3)
        self.start(gas_ttl=1)
        current = self.ingest(frozen)['co']
        self.assertEqual(current['received_at'], before['received_at'])
        self.assertFalse(current['available'])
        self.assertEqual(current['ttl_seconds'], 1)
        self.start(gas_ttl=30)
        repeated = self.ingest(frozen)['co']
        self.assertFalse(repeated['available'])
        self.assertEqual(repeated['ttl_seconds'], 1)
        self.assertEqual(repeated['received_at'], before['received_at'])
        future = sample(self.now + timedelta(seconds=10))
        self.assertEqual(self.ingest(future)['co']['quality'], 'clock_future')
        self.assertTrue(self.ingest(sample(self.now))['co']['available'])
        self.advance(10)
        self.start()
        self.assertEqual(self.ingest(future)['co']['quality'], 'clock_future')
        with self.store.transaction() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM samples WHERE channel LIKE 'rgb%'").fetchone()[0], 0)

    def test_t04_time_quality_and_paged_gaps(self):
        old = sample(self.now)
        self.ingest(old)
        self.advance(16)
        row = self.ingest(old)['co']
        self.assertEqual((row['freshness'], row['value'], row['available']), ('stale', None, False))
        self.advance(1)
        for invalid in ('2026-02-01', '2026-02-01T18:00:00', '2026-02-01T01:01:01+99:00', None, 42):
            p = sample(self.now)
            p['gas']['time'] = invalid
            self.assertEqual(self.ingest(p)['o2']['quality'], 'invalid_time')
        future = sample(self.now + timedelta(seconds=12))
        self.assertEqual(self.ingest(future)['co']['quality'], 'clock_future')
        self.advance(1)
        self.ingest({}, 'offline')
        self.advance(1)
        self.ingest({}, 'offline')
        self.advance(1)
        self.assertTrue(self.ingest(sample(self.now))['co']['available'])
        full = self.history()['items']
        gaps = [i for i in full if i['kind'] == 'gap']
        self.assertEqual([g['reason'] for g in gaps], ['offline', 'clock_future', 'invalid_time', 'stale'])
        self.assertEqual(instant(gaps[0]['ended_at']) - instant(gaps[0]['at']), timedelta(seconds=2))
        page = self.history(limit='1')
        seen = list(page['items'])
        self.advance(1)
        self.ingest(sample(self.now))
        self.reject('INVALID_CURSOR', self.history, 'ch4', cursor=page['next_cursor'], limit='1')
        while token := page['next_cursor']:
            page = self.history(limit='1', cursor=token)
            seen.extend(page['items'])
        self.assertEqual(seen, full)
        self.reject('INVALID_REQUEST', self.history, 'rgb1')
        self.reject('INVALID_REQUEST', self.history, start=utc(self.now - timedelta(days=2)))
        self.reject('INVALID_CURSOR', self.history, limit='501')
        self.reject('INVALID_CURSOR', self.history, cursor=token or 'forged')

    def test_t05_independent_freshness_no_images_and_no_rgb_history(self):
        p = sample(self.now)
        p['images']['times']['rgb1'] = utc(self.now - timedelta(seconds=3))
        p['images']['fps']['rgb2'] = None
        p['gas'] = None
        rows = self.ingest(p)
        self.assertFalse(rows['rgb1']['available'])
        self.assertTrue(rows['rgb2']['available'])
        self.assertTrue(rows['thermal']['available'])
        self.assertIsNone(rows['rgb2']['fps'])
        self.assertEqual(rows['o2']['quality'], 'missing')
        self.advance(2)
        self.assertTrue(self.ingest(p)['thermal']['available'])
        self.advance(4)
        self.assertFalse(self.ingest(p)['thermal']['available'])
        with self.store.transaction() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM samples').fetchone()[0], 1)
        self.assertEqual({r['quality'] for r in self.ingest(dict(gas=None, images=None)).values()}, {'missing'})
        p['images']['thermal'] = False
        self.assertIsNone(self.ingest(p)['thermal']['value'])


class Episodes(TelemetryCase):
    def test_t06_smoke_unknown_muted_stopped_and_restart(self):
        start = self.now
        self.ingest(sample(self.now, alarms=['smoke']))
        item, = self.alerts()['items']
        self.assertIsNone(item['basis'])
        self.assertEqual(item['quality'], 'status_only')
        self.advance(1)
        muted = sample(self.now, alarms=['smoke'])
        muted['controls']['buzzer'] = False
        self.ingest(muted)
        muted_item, = self.alerts()['items']
        self.assertEqual([(v['signals'], v['buzzer'], v['recording']) for v in muted_item['changes']],
                         [(['linkage'], False, True), (['linkage'], True, True)])
        last = self.now
        for body in (dict(recording=False, controls={'alarms': []}), dict(controls=None), {}, dict(recording=True)):
            self.advance(1)
            self.ingest(body)
            current_item, = self.alerts()['items']
            self.assertEqual(current_item['last_seen'], utc(last))
            self.assertEqual(current_item['state'], 'unknown')
        self.ingest({}, 'offline')
        self.start()
        self.advance(1)
        self.ingest(sample(self.now, alarms=['smoke']))
        restored, = self.alerts()['items']
        self.assertEqual(restored['first_seen'], utc(start))
        self.assertEqual(restored['last_seen'], utc(self.now))
        self.assertEqual(restored['alert_id'], item['alert_id'])
        self.advance(1)
        self.ingest(sample(self.now))
        cleared = self.alerts()['items'][0]
        self.assertEqual(cleared['state'], 'cleared')
        self.assertIsNone(cleared['reviewed_at'])
        self.ingest(sample(self.now, alarms=['smoke']))
        self.assertEqual(self.alerts()['pending_count'], 2)

    def test_t07_continuous_sources_and_confirmations(self):
        for channel in ('co', 'thermal', 'smoke'):
            for _ in range(4):
                self.advance(1)
                self.ingest(sample(self.now, alarms=[channel]))
        page = self.alerts(limit='1', pending='true')
        self.assertEqual(page['pending_count'], 3)
        item, = page['items']
        self.assertEqual(item['channel'], 'smoke')
        self.reject('INVALID_CURSOR', self.alerts, cursor=page['next_cursor'], limit='1')
        self.assertEqual(self.alerts(limit='1', pending='true', cursor=page['next_cursor'])['items'][0]['channel'],
                         'thermal')
        self.action(item, 'read', 'read-1')
        self.assertEqual(self.alerts()['pending_count'], 3)
        self.reject('REVISION_CONFLICT', self.action, item, 'review', 'other', note='复核')
        updated = self.alerts()['items'][0]
        self.action(updated, 'note', 'note-1', note='暂缺任务')
        self.assertEqual(self.alerts()['pending_count'], 3)
        item = self.alerts()['items'][0]
        receipt = self.action(item, 'review', 'review-1', note='已人工核对')
        self.assertEqual(self.alerts()['pending_count'], 2)
        self.assertEqual(self.action(item, 'lookup', 'review-1'), receipt)
        self.assertEqual(self.action(item, 'review', 'review-1', note='已人工核对'), receipt)
        self.reject('ACTION_ID_CONFLICT', self.action, item, 'review', 'review-1', note='另一意见')
        self.start()
        self.assertEqual(self.action(item, 'lookup', 'review-1'), receipt)
        for _ in range(5):
            self.ingest(sample(self.now, alarms=['smoke']))
        self.assertEqual(self.alerts()['pending_count'], 2)
        detail = self.alerts(alert_id=item['alert_id'], limit='2')
        old = self.alerts(alert_id=item['alert_id'], limit='2', cursor=detail['next_cursor'])
        self.assertEqual([v['action'] for p in (detail, old) for v in p['items'][0]['changes']],
                         ['review', 'note', 'read', 'upstream'])

    def test_t07_module_hint_and_linkage_independent(self):
        p = sample(self.now)
        p['gas']['readings']['o2'].update(status='low_alarm', message='O2传感器低报状态，当前浓度 20.90%VOL')
        rows = self.ingest(p)
        self.assertEqual(rows['o2']['value'], 20.9)
        self.assertEqual(self.alerts()['items'][0]['signals'], ['module'])
        self.advance(1)
        p = sample(self.now, alarms=['o2'])
        p['gas'] = None
        self.ingest(p)
        item, = self.alerts()['items']
        self.assertEqual(item['signals'], ['linkage', 'module'])
        self.assertEqual(item['quality'], 'missing')
        self.advance(1)
        self.ingest(sample(self.now))
        self.assertEqual(self.alerts()['items'][0]['state'], 'cleared')
        self.assertEqual(self.alerts()['pending_count'], 1)

    def test_t07_partial_control_list_and_structured_hardware_alarm_without_concentration(self):
        self.ingest(sample(self.now, alarms=['smoke']))
        self.advance(1)
        payload = sample(self.now)
        payload['controls']['alarms'] = ['thermal', 'unknown-private', ['invalid']]
        payload['gas']['readings']['o2'].update(value=None, status='low_alarm')
        controls = normalize(payload, self.now, self.telemetry.settings)['controls']
        self.assertEqual(controls['alarms'], ['thermal'])
        self.assertFalse(controls['alarms_complete'])
        self.ingest(payload)
        rows = {r['channel']: r for r in self.alerts()['items']}
        self.assertEqual(rows['smoke']['state'], 'unknown')
        self.assertEqual(rows['thermal']['signals'], ['linkage'])
        self.assertEqual(rows['o2']['signals'], ['module'])
        self.assertEqual(rows['o2']['quality'], 'null_value')
        self.assertIsNone(rows['o2']['basis']['value'])
        self.assertNotIn('unknown-private', json.dumps(rows))

    def test_t07_atomic_same_action_and_source_isolation(self):
        self.ingest(sample(self.now, alarms=['co']))
        item, = self.alerts()['items']
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda _: self.action(item, 'read', 'same'), range(5)))
        self.assertTrue(all(r == results[0] for r in results))
        self.assertEqual(self.alerts()['items'][0]['version'], 2)
        self.start(source_id='other')
        self.assertEqual(self.alerts()['items'], [])
        self.reject('NOT_FOUND', self.action, item, 'lookup', 'same')
        self.reject('NOT_FOUND', self.action, item, 'read', 'second')
        self.start()
        self.assertEqual(self.action(item, 'lookup', 'same'), results[0])
        with self.assertRaises(ValueError):
            self.start(robot_id='relabelled')


class Evidence(TelemetryCase):
    def managed(self, target=POINT):
        self.scene.start(target)
        incident = self.scene.abnormal(target)
        return dict(mission_id=self.scene.mid, target_id=target, mode='exercise', observed_at=self.scene.now,
                    incident_id=incident['event_id'], observation_id=incident['observation_id'],
                    evidence_id=incident['evidence_id'])

    def register(self, selected, **extra):
        self.start(source_id='registered', robot_id=self.scene.config.robot_id,
                   target_id=POINT, mission_id=selected['mission_id'], **extra)
        self.ingest(sample(self.now, alarms=['co']))
        return self.alerts()['items'][0]

    def test_t08_cannot_pin_missing_stale_or_disputed_scalar(self):
        good = self.managed()
        for kind in ('missing', 'stale', 'conflict', 'removed'):
            with self.subTest(kind=kind):
                self.start(source_id='registered-'+kind, robot_id=self.scene.config.robot_id,
                           target_id=POINT, mission_id=good['mission_id'])
                data = sample(self.now, alarms=['co'])
                if kind == 'missing':
                    data['gas'] = None
                if kind == 'stale':
                    data['gas']['time'] = utc(self.now - timedelta(seconds=90))
                self.ingest(data)
                if kind == 'conflict':
                    data['gas']['readings']['co']['value'] = '71'
                    self.ingest(data)
                if kind == 'removed':
                    with self.store.transaction(write=True) as db:
                        db.execute("DELETE FROM samples WHERE scope=? AND channel='co'", (self.store.scope,))
                item, = self.alerts()['items']
                self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'ref', note='核对', association=good)
                self.assertEqual(self.alerts()['pending_count'], 1)
                with self.store.transaction() as db:
                    self.assertEqual(db.execute('SELECT count(*) FROM pinned').fetchone()[0], 0)

    def test_t08_reconfiguration_cannot_reassign_an_old_sample_or_alarm(self):
        good = self.managed()
        params = dict(source_id='assignment', robot_id=self.scene.config.robot_id, target_id=POINT,
                      mission_id=good['mission_id'])
        self.start(**dict(params, target_id='P04-CAB'))
        data = sample(self.now, alarms=['smoke'])
        self.ingest(data)
        self.start(**params)
        data['controls']['alarms'].append('co')
        self.ingest(data)
        for row in (self.history(),self.alerts(),self.telemetry.latest()):
            self.assertIsNone(row['source']['mission_id'])
            self.assertIsNone(row['source']['target_id'])
        for alert in self.alerts()['items']:
            self.reject('EVIDENCE_CONFLICT', self.action, alert, 'link', 'ref', note='旧样本', association=good)
        self.advance(1)
        self.ingest(sample(self.now))
        self.advance(1)
        data = sample(self.now, alarms=['co','smoke'])
        self.ingest(data)
        self.start(**params, provider='go2', local_port=8000)
        self.ingest(data)
        for alert in self.alerts()['items'][:2]:
            self.reject('EVIDENCE_CONFLICT', self.action, alert, 'link', 'ref', note='旧入口', association=good)
        self.assertEqual(len([e for e in self.history()['items'] if e['kind']=='sample']), 3)
        self.assertEqual(self.alerts()['pending_count'], 4)

    def test_t08_exact_managed_binding_and_pinned_retention(self):
        good = self.managed()
        other = self.managed()
        item = self.register(good)
        for association in (other, dict(good, mode='field'), dict(good, mission_id=other['mission_id']),
                            dict(good, target_id='P04'), dict(good, evidence_id=other['evidence_id']),
                            dict(good, observation_id=other['observation_id']), dict(good, incident_id=other['incident_id']),
                            dict(good, observed_at='2026-02-01T11:59:59Z')):
            with self.subTest(selection=association):
                self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=association)
        self.reject('INVALID_REQUEST', self.action, item, 'link', 'bind', note='核对',
                    association=dict(good, robot_id=self.scene.config.robot_id))
        self.assertEqual(self.alerts()['pending_count'], 1)
        self.assertFalse((self.scene.store.root / 'dispatch.sqlite3').exists())
        receipt = self.action(item, 'link', 'bind', note='人工确认演练时间及点位', association=good)
        self.assertEqual(receipt['association']['incident_id'], good['incident_id'])
        self.assertEqual(receipt['association']['photo_clock'], 'received_at')
        self.assertEqual(self.alerts()['pending_count'], 0)
        self.advance(1)
        self.ingest(sample(self.now))
        self.advance(90000)
        self.ingest(sample(self.now))
        with self.store.transaction() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM samples WHERE channel="co"').fetchone()[0], 2)
            self.assertEqual(db.execute('SELECT count(*) FROM samples WHERE channel="ch4"').fetchone()[0], 1)
            pin = db.execute('SELECT basis FROM pinned JOIN samples ON sample_id=id').fetchone()
            self.assertEqual(json.loads(pin[0])['association'], receipt['association'])
        with self.store.transaction(write=True) as db:
            for table, field in [('pinned','basis'), ('changes','body'), ('receipts','response')]:
                for sql in (f'DELETE FROM {table}', f'UPDATE {table} SET {field}=?'):
                    with self.assertRaisesRegex(sqlite3.IntegrityError, 'immutable'):
                        db.execute(sql, ('{}',) if '?' in sql else ())
        self.assertFalse((self.scene.store.root / 'dispatch.sqlite3').exists())
        self.assertFalse(self.scene.service.operations.exists())

    def test_t08_original_missing_tampered_and_superseded(self):
        good = self.managed()
        item = self.register(good)
        record = self.scene.store.incident_record(good['incident_id'])
        path = self.scene.store.root / record['file_path']
        original = path.read_bytes()
        path.write_bytes(b'!' + original[1:])
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=good)
        path.unlink()
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=good)
        self.assertEqual(self.alerts()['pending_count'], 1)
        path.write_bytes(original)
        self.scene.observe(POINT, None, supersedes=good['observation_id'])
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=good)
        self.assertEqual(self.alerts()['items'][0]['version'], 1)

    def test_t08_source_time_mission_audit_and_replay(self):
        good = self.managed()
        item = self.register(good, origin='physical')
        self.assertEqual(item['source']['origin'], 'physical')
        self.assertEqual(item['source']['purpose'], 'exercise')
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=good)
        for bad in ({'robot_id':'other-robot'}, {'mission_id':''}, {'target_id':''}):
            self.start(**(dict(source_id='untrusted-'+next(iter(bad)), robot_id=self.scene.config.robot_id,
                               mission_id=good['mission_id'], target_id=POINT) | bad))
            self.ingest(sample(self.now, alarms=['co']))
            self.reject('EVIDENCE_CONFLICT', self.action, self.alerts()['items'][0], 'link', 'bind',
                        note='核对', association=good)
        self.advance(301)
        item = self.register(good)
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'bind', note='核对', association=good)
        self.advance(1)
        self.ingest(sample(self.now))
        late = self.scene.abnormal(POINT)
        updated = dict(good, incident_id=late['event_id'], evidence_id=late['evidence_id'],
                       observation_id=late['observation_id'], observed_at=self.scene.now)
        self.advance(1)
        item = self.register(updated)
        receipt = self.action(item, 'link', 'late', note='人工复核', association=updated)
        with self.scene.store._db(write=True) as db:
            db.execute("DELETE FROM mission_audit_v1 WHERE transition='incidents'")
        self.assertEqual(self.action(item, 'link', 'late', note='人工复核', association=updated), receipt)
        self.assertEqual(self.action(item, 'lookup', 'late'), receipt)
        self.advance(1)
        self.ingest(sample(self.now))
        self.advance(1)
        item = self.register(updated)
        self.reject('EVIDENCE_CONFLICT', self.action, item, 'link', 'no-proof', note='核对', association=updated)
        with self.store.transaction() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM receipts').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT count(*) FROM pinned').fetchone()[0], 1)
