"""A real P04-SENSOR V1 batch and an unrelated status feed coexist at one evidence root."""
from contextlib import closing
from datetime import datetime, timezone
import json
import sqlite3
from time import monotonic, sleep
import unittest

from http_support import running
from roadwatch_config import load
from roadwatch_telemetry.service import Telemetry
from scripts.telemetry_fixture import provider, sample
import test_incident_closed_loop as joint


class Isolation(unittest.TestCase):
    def test_t10_review_does_not_enter_a_model_pin_or_device_decision(self):
        case = joint.Joint()
        self.addCleanup(case.doCleanups)
        case.setUp(dashboard_mode='external')
        case.report()
        scope = case.api(case.path[:-1])
        incident, = scope['incidents']
        observation, = scope['observations']
        event = case.event
        source = 'independent-synthetic-source'
        note = 'telemetry-only-operator-note'
        upstream = self.enterContext(running(provider(
            lambda: sample(datetime.now(timezone.utc), alarms=['co', 'thermal', 'smoke']))))
        config = load(case.app.evidence.root, {}, {
            'telemetry.enabled': True, 'telemetry.local_port': upstream.server_port,
            'telemetry.origin': 'synthetic', 'telemetry.source_id': source,
            'telemetry.mission_id': case.mid, 'telemetry.robot_id': case.record['robot_id'],
            'telemetry.target_id': joint.POINT,
        })
        service = Telemetry(config, case.app.evidence)
        self.addCleanup(service.close)
        seen = []

        def model(name, state):
            answer = joint.model(name, state)

            def check(_, inputs, schema, images):
                seen.append(json.dumps([state, inputs], default=str))
                return answer(_, inputs, schema, images)
            return check

        def devices():
            with closing(sqlite3.connect(case.app.devices.path)) as db:
                return list(db.execute('SELECT id,body FROM devices ORDER BY id'))

        def basis():
            with case.rt.db() as db:
                return (case.rt.row(db, case.sid)['initial'],
                        list(map(tuple, db.execute('SELECT * FROM orders WHERE sid=?', (case.sid,)))),
                        list(map(tuple, db.execute('SELECT * FROM actions WHERE sid=?', (case.sid,)))))

        before = devices()
        service.start()
        end = monotonic() + 3
        while service.latest()['link'] != 'connected' and monotonic() < end:
            sleep(.02)
        self.assertEqual(service.latest()['link'], 'connected')
        self.assertEqual(case.rt.list_sessions(), [])
        self.assertEqual(case.api('work-orders?incident_id='+event)['locator']['state'], 'not_started')
        case.rt.models = model
        first = case.start(False)
        original = basis()
        initial = json.loads(original[0])
        self.assertIsNotNone(initial['sensor_pin'])
        digest = case.rt.sensors.resolve(initial).digest
        self.assertEqual(first['work_order_version'], 1)
        self.assertGreater(len(seen), 0)
        calls = len(seen)
        co = next(r for r in service.queries.page('alerts', {})['items'] if r['channel'] == 'co')
        association = dict(mission_id=case.mid, mode='exercise', target_id=joint.POINT, incident_id=event,
                           evidence_id=incident['evidence_id'], observation_id=observation['observation_id'],
                           observed_at=observation['observed_at'])
        data = dict(action_id='operator-link', action='link', note=note, expected_version=co['version'],
                    association=association)
        result = service.reviews.submit(co['alert_id'], data, lambda f, *a: f(*a))
        self.assertEqual(result['association']['incident_id'], event)
        self.assertEqual(basis(), original)
        self.assertEqual(len(seen), calls)
        locator = case.api('work-orders?incident_id='+event)
        self.assertEqual(locator['total'], 1)
        self.assertEqual(locator['locator']['order_id'], 'WO-'+event)
        self.assertEqual(locator['locator']['session_id'], case.sid)
        self.assertEqual(case.rt.get_session(case.sid), first)
        # Continue only through explicit, native human actions. Recheck the pinned
        # digest after the return and the two distinct feedback originals.
        for version, action in enumerate(('approve', 'acknowledge', 'feedback', 'return_for_followup',
                                           'feedback', 'accept'), 2):
            refs = [case.photo(1 if version == 4 else 2)] if action == 'feedback' else []
            updated = case.human(action, refs)
            self.assertEqual(updated['work_order_version'], version)
        final = basis()
        self.assertEqual(final[0], original[0])
        self.assertEqual(len(final[2]), 6)
        self.assertEqual(case.rt.sensors.resolve(json.loads(final[0])).digest, digest)
        self.assertEqual(case.api('work-orders?incident_id='+event)['total'], 1)
        self.assertEqual(case.api(case.path[:-1])['hazard_verification'], 'unverified')
        self.assertEqual(devices(), before)
        self.assertEqual(case.counts(), (0, 0))
        self.assertEqual(service.queries.page('alerts', {})['pending_count'], 2)
        for private in (source, note, co['alert_id'], 'operator-link'):
            self.assertNotIn(private, str(seen))
            self.assertNotIn(private, str(final))
