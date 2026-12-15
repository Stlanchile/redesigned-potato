import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from agent_runtime.knowledge import projection
from agent_runtime.provider import ModelError
from agent_runtime.tools import Context, Request
from evidence_store import EvidenceStore
from http_support import json_request, running
from incident_agents.contracts import ContractError, Message, object_schema
from incident_agents.analysis import validate_plan
from mock_robot import JPEG
from roadwatch_config import load
from roadwatch_evaluation.common import dataset
from roadwatch_evaluation.missions import CURRENT, KEY, LATER, START, Scenario, run_case
from roadwatch_missions.history import agent_history
from roadwatch_missions.service import Missions
from roadwatch_missions.store import Conflict
from roadwatch_sensors.fixture import fixture as sensor_fixture
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, fixture
from robot_gateway import Capture, RobotConfig, utc_now
from server import RoadWatchServer
from test_incident_agents import model_output
from test_swarm_runtime import META, capture, model, runtime, wait


class Lifecycle(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.s = Scenario(self.root, JPEG)

    def test_category_recurrence_by_exact_target_and_day(self):
        s = self.s
        target = 'P04-SENSOR'
        s.now = '2026-11-01T00:00:00.000Z'
        s.start(target)
        for key in ('P04', 'P04-CAB', target):
            s.observe(key, 'electrical_anomaly')
        for category in ('lighting', 'environment_anomaly', 'other'):
            s.observe(target, category)
        s.now = '2026-11-02T00:00:00.000Z'
        s.start(target)
        for category, count in [('electrical_anomaly', 2), ('equipment_overtemperature', 1),
                                ('indicator_anomaly', 1), ('meter_reading_anomaly', 1),
                                ('environment_anomaly', 2), ('other', None), (None, None)]:
            with self.subTest(category=category):
                obs = s.observe(target, category)
                data = s.service.read(s.mid, 'history', target_id=target, observation_id=obs['observation_id'])
                self.assertEqual(len(data['observations']), 4)
                if count is None:
                    self.assertIsNone(data['recurrence'])
                else:
                    self.assertEqual(data['recurrence'], dict(category=category, recurring=count > 1,
                        occurrences=count, distinct_missions=count, days=30,
                        dates=['2026-11-01', '2026-11-02'][-count:]))

    def test_history_source_and_catalog_isolation_after_restart(self):
        s = self.s
        s.start()
        s.observe()
        with s.store._db(write=True) as db:
            db.execute("UPDATE missions_v1 SET catalog_version='previous' WHERE mission_id=?", (s.mid,))
        s.start()
        s.observe()
        with s.store._db(write=True) as db:
            db.execute("UPDATE mission_observations_v1 SET provenance='field' WHERE mission_id=?", (s.mid,))
        s.now = CURRENT
        s.start()
        s.observe()
        reopened = Missions(EvidenceStore(s.store.root), s.settings)
        history = reopened.read(s.mid, 'history', target_id=KEY)
        self.assertEqual(history['observations'], [])
        self.assertEqual(history['recurrence']['occurrences'], 1)

    def test_window_pagination_and_agent_projection(self):
        from types import SimpleNamespace
        from roadwatch_missions.store import binding

        s = self.s
        s.now = '2026-11-02T00:00:00.000Z'
        s.start()
        code = 'indicator_anomaly'
        s.observe(category=code, observed_at='2026-11-01T23:59:59.999Z')
        photos = [s.send('captures', target_id=KEY)['evidence_id'] for _ in range(2)]
        s.observe(category=code, evidence_ids=photos)
        s.observe(category=code)
        s.now = '2026-11-03T00:00:00.000Z'
        for _ in range(50):
            s.observe(category='lighting')
        s.now = '2026-12-02T00:00:00.000Z'
        s.start()
        s.observe(category=code)
        ref = s.send('captures', target_id=KEY)['evidence_id']
        oid = s.observe(category=code, evidence_ids=[ref])['observation_id']
        event = s.send('incidents', observation_id=oid, evidence_id=ref, risk_level='low')['event_id']
        params = dict(target_id=KEY, observation_id=oid)
        first, last = [s.service.read(s.mid, 'history', offset=n, **params) for n in (0, 50)]
        self.assertTrue(first['has_more'])
        self.assertFalse(last['has_more'])
        self.assertEqual([len(page['observations']) for page in (first, last)], [50, 3])
        self.assertEqual(first['recurrence'], last['recurrence'])
        self.assertEqual(first['recurrence'], dict(recurring=True, category=code, occurrences=3,
            distinct_missions=2, dates=['2026-11-02', '2026-12-02'], days=30))
        with s.store._db() as db:
            record = binding(db, event)
        state = dict(mission_binding=record, location=KEY, incident_id=event, evidence_id=ref,
                     robot_id=s.config.robot_id, fixture=True)
        summary = agent_history(SimpleNamespace(path=s.service.operations, evidence=s.store), state)
        self.assertTrue(summary['truncated'])
        self.assertEqual(summary['recurrence'], first['recurrence'])
        self.assertEqual(summary['observations'], [dict(date='2026-11-03', result='abnormal', category='lighting')] * 12)
        self.assertNotIn('private inspection note', str(summary))
        self.assertNotIn(ref, str(summary))

    def test_close_requires_readable_existing_journal(self):
        s = self.s
        s.start()
        s.abnormal()
        path = s.service.operations
        path.parent.mkdir(parents=True, exist_ok=True)
        for data in (b'not sqlite', b''):
            path.write_bytes(data)
            with self.subTest(data), self.assertRaises(Conflict):
                s.send('actions', action='close')
            self.assertEqual(s.service.read(s.mid)['status'], 'active')
        path.unlink()
        result = s.send('actions', action='close')
        path.write_bytes(b'broken')
        self.assertEqual(s.service.mutate(*s.last), result)

    def test_offline(self):
        cases = dataset('missions')['cases']
        self.assertGreaterEqual(len(cases), 16)
        for case in cases:
            with self.subTest(case['case_id']), TemporaryDirectory() as root:
                self.assertTrue(run_case(case, root)['passed'])

    def test_event_cursor_skips_managed_tail_and_sees_next_public_event(self):
        s = self.s
        prior, _ = s.store.report(capture(s.store), META)
        s.start()
        s.abnormal()
        page, cursor, more = s.store.event_page(0, 1)
        self.assertEqual([e['id'] for e in page], [prior['id']])
        self.assertFalse(more)
        self.assertEqual(cursor, 2)
        self.assertEqual(s.store.event_page(1, 1), ([], cursor, False))
        self.assertEqual(s.store.event_page(99, 1), ([], 99, False))
        following, _ = s.store.report(capture(s.store), META)
        page, _, more = s.store.event_page(cursor, 1)
        self.assertFalse(more)
        self.assertEqual([e['id'] for e in page], [following['id']])

    def test_lazy_and_concurrent_creation_and_capture(self):
        s = self.s
        self.assertEqual(s.service.read()['missions'], [])
        self.assertFalse(s.store.root.exists())
        action = dict(title='任务', mode='exercise', action_id='same', expected_revision=0,
                      targets=[dict(target_id=KEY, requirement='查验')])
        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(lambda _: s.service.mutate('create', None, action), range(10)))
        self.assertEqual(len(s.service.read()['missions']), 1)
        self.assertTrue(all(r == results[0] for r in results))
        s.mid, s.revision = results[0]['mission_id'], 1
        s.send('actions', action='edit', title='修改', targets=action['targets'])
        s.send('actions', action='activate')
        with self.assertRaises(Conflict):
            s.send('actions', action='edit', targets=action['targets'])
        body = dict(target_id=KEY, action_id='only-once', expected_revision=s.revision)
        with patch.object(s, 'capture', wraps=s.capture) as camera, ThreadPoolExecutor(5) as pool:
            records = list(pool.map(lambda _: s.service.mutate('captures', s.mid, body), range(5)))
            camera.assert_called_once()
        self.assertTrue(all(r == records[0] for r in records))
        with self.assertRaises(Conflict):
            s.service.mutate('captures', s.mid, dict(body, target_id='P03'))
        after = Missions(EvidenceStore(s.store.root), s.settings)
        self.assertEqual(after.mutate('captures', s.mid, body), records[0])
        self.assertEqual(len(list(s.store.root.rglob('*.jpg'))), 1)

    def test_slow_capture_does_not_block_manual_entry_or_commit_stale_photo(self):
        s = self.s
        s.start()
        entered, release = Event(), Event()
        original = s.capture
        def camera():
            entered.set()
            release.wait(5)
            return original()
        with patch.object(s, 'capture', camera), ThreadPoolExecutor(2) as pool:
            pending = pool.submit(s.service.mutate, 'captures', s.mid,
                                  dict(action_id='slow', expected_revision=s.revision, target_id=KEY))
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(pool.submit(s.observe).result(timeout=2)['coverage']['covered'], 1)
            finally:
                release.set()
            with self.assertRaises(Conflict):
                pending.result()
        self.assertEqual(s.service.read(s.mid)['evidence'], [])
        self.assertFalse(list(s.store.root.rglob('*.jpg')))

    def test_cancel_freeze_and_reviewed_link_on_other_plan(self):
        s = self.s
        s.start()
        s.send('actions', action='close', reason='漏检')
        fid = s.service.read(resource='follow-ups')['follow_ups'][0]['follow_up_id']
        s.now = CURRENT
        plan = [dict(target_id=KEY, requirement='检查')]
        s.revision = 0
        other = s.send('create', title='下一次', mode='exercise', targets=plan)
        s.send('follow-ups', mission_id=s.mid, action='associate', follow_up_id=fid)
        s.start(links=[fid])
        oid = s.observe(category=None)['observation_id']
        s.send('follow-ups', mission_id=s.mid, action='review', follow_up_id=fid,
               observation_id=oid, outcome='现场复查已记录')
        s.mid, s.revision = other['mission_id'], 2
        s.send('actions', action='edit', title='已调整', targets=plan)
        self.assertEqual(s.service.read(s.mid)['follow_ups'][0]['reviewed_observation_id'], oid)
        self.assertEqual(s.send('actions', action='cancel')['status'], 'cancelled')
        with self.assertRaises(Conflict):
            s.send('actions', action='activate')

    def test_comparison_requires_selected_observation_and_both_originals(self):
        s = self.s
        s.start()
        past = s.abnormal()
        s.now = CURRENT
        s.start()
        first = s.abnormal()
        second = s.abnormal()
        params = dict(target_id=KEY, observation_id=first['observation_id'],
                      current_evidence_id=second['evidence_id'], previous_evidence_id=past['evidence_id'])
        with self.assertRaises(ValueError):
            s.service.read(s.mid, 'history', **params)
        params['current_evidence_id'] = first['evidence_id']
        (s.store.root / s.store.get(past['evidence_id'])['file_path']).unlink()
        pair = s.service.read(s.mid, 'history', **params)['comparison']
        self.assertIsNone(pair['identical'])
        self.assertEqual(pair['previous']['integrity'], 'unavailable')
        self.assertNotIn('image_url', pair['previous'])

    def test_field_camera_requires_authorization_with_operator_seat(self):
        settings = load(self.root, {}, {'security.operator_token': 'test-only-operator-token'})
        server = RoadWatchServer(('127.0.0.1', 0), RobotConfig(), self.s.store.root, settings=settings)
        self.enterContext(running(server))
        path = '/api/robots/TRON1-01/'
        with patch.object(server.robot, 'capture') as camera:
            self.assertEqual(json_request(server, 'POST', path+'capture', **{'X-RoadWatch-Capture':'1'})[0], 403)
            camera.assert_not_called()

    def test_rollback_cleans_file_and_association(self):
        s = self.s
        s.start()
        with patch('roadwatch_missions.service.coverage', side_effect=OSError), self.assertRaises(OSError):
            s.send('captures', target_id=KEY)
        self.assertFalse(list(s.store.root.rglob('*.jpg')))
        self.assertFalse(s.service.read(s.mid)['evidence'])
        self.assertEqual(s.service.read(s.mid)['revision'], 2)

    def test_correction_cutoff_and_missing_original(self):
        s = self.s
        s.start()
        first = s.abnormal()
        s.now = LATER
        s.observe(category=None, supersedes=first['observation_id'])
        with self.assertRaises(Conflict):
            s.observe(supersedes=first['observation_id'])
        s.start()
        s.observe(observed_at=CURRENT)
        self.assertTrue(s.service.read(s.mid, 'history', target_id=KEY)['recurrence']['recurring'])
        s.observe()
        self.assertFalse(s.service.read(s.mid, 'history', target_id=KEY)['recurrence']['recurring'])
        eid = s.send('captures', target_id=KEY)['evidence_id']
        oid = s.observe(evidence_ids=[eid])['observation_id']
        (s.store.root / s.store.get(eid)['file_path']).unlink()
        with self.assertRaises(OSError):
            s.send('incidents', observation_id=oid, evidence_id=eid)
        self.assertFalse(s.service.read(s.mid)['incidents'])

    def test_http_without_swarm_and_legacy_route_isolation(self):
        s = self.s
        prior, _ = s.store.report(capture(s.store), dict(META, inspection_point_id=KEY))
        settings = load(self.root, {}, {'security.operator_token': 'test-only-operator-token'})
        server = RoadWatchServer(('127.0.0.1', 0), s.config, s.store.root, settings=settings)
        self.enterContext(running(server))
        auth = {'Authorization': 'Bearer test-only-operator-token'}
        base = '/api/missions'
        def api(method, path, payload=None, **headers):
            return json_request(server, method, base+path, payload, **headers)
        body = dict(title='巡检', mode='exercise', action_id='new', expected_revision=0,
                    targets=[dict(target_id=KEY, requirement='巡检')])
        self.assertEqual(api('POST', '', body)[0], 403)
        self.assertEqual(api('POST', '', body, Origin='https://invalid.example', **auth)[0], 403)
        for query in ('?resource=x', '?self=x', '?mid=x', '?mode=x&mode=y'):
            self.assertEqual(api('GET', query, **auth)[0], 400)
        code, created = api('POST', '', body, **auth)
        self.assertEqual(code, 201)
        mid = '/' + created['mission_id']
        self.assertEqual(api('POST', '', dict(body, title='conflict'), **auth)[0], 409)
        action = dict(action='activate', action_id='activate', expected_revision=1)
        self.assertEqual(api('POST', mid+'/actions', action, **auth)[0], 200)
        self.assertEqual(api('POST', mid+'/actions', dict(action, action_id='stale'), **auth)[0], 409)
        with patch.object(server.robot, 'capture', s.capture):
            code, photo = api('POST', mid+'/captures', dict(action_id='c', expected_revision=2, target_id=KEY),
                              **auth, **{'X-RoadWatch-Capture': '1'})
        self.assertEqual(code, 201)
        eid = photo['evidence_id']
        for url in ['/api/evidence/'+eid, photo['image_url']]:
            self.assertEqual(json_request(server, 'GET', url)[0], 404)
            self.assertEqual(json_request(server, 'GET', url, **auth)[0], 200)
        for method, path, payload in [('PATCH', '/api/evidence/'+eid, META),
                                      ('POST', '/api/events', dict(META, evidence_id=eid))]:
            self.assertEqual(json_request(server, method, path, payload)[0], 403)
            self.assertEqual(json_request(server, method, path, payload, **auth)[0], 409)
        code, observation = api('POST', mid+'/observations', dict(action_id='o', expected_revision=3, target_id=KEY,
            observed_at=START, note='private note', result='abnormal', category='lighting', evidence_ids=[eid]), **auth)
        self.assertEqual(code, 201)
        code, incident = api('POST', mid+'/incidents', dict(action_id='i', expected_revision=4,
            evidence_id=eid, observation_id=observation['observation_id']), **auth)
        self.assertEqual(code, 201)
        self.assertEqual(api('POST', mid+'/actions', dict(action_id='end', expected_revision=5, action='close'),
                             **auth)[0], 200)
        for path in ['', '/catalog', '/follow-ups', mid, mid+'/history?target_id='+KEY, mid+'/report']:
            self.assertEqual(api('GET', path)[0], 403)
            self.assertEqual(api('GET', path, **auth)[0], 200)
        following, _ = s.store.report(capture(s.store), dict(META, inspection_point_id=KEY))
        first, cursor, more = s.store.event_page(0, 1)
        self.assertTrue(more)
        self.assertEqual(first[0]['id'], prior['id'])
        second, _, more = s.store.event_page(cursor, 1)
        self.assertFalse(more)
        self.assertEqual(second[0]['id'], following['id'])
        self.assertEqual(len(s.store.list(2, 0)), 2)
        self.assertEqual(sum(s.store.history_counts(following['id']).values()), 1)
        with self.assertRaises(ValueError):
            s.store.history_counts(incident['event_id'])
        for path in ['/api/events', '/api/events?after=0', '/api/evidence']:
            for headers in (auth, {}):
                feed = str(json_request(server, 'GET', path, **headers))
                self.assertNotIn(eid, feed)
                self.assertNotIn(incident['event_id'], feed)


def history_model(agent, state):
    def call(_, inputs, schema, images):
        if agent == 'analysis' and not inputs['previous_evidence_requests']:
            return model_output('evidence_request', dict(operation='mission.history'))
        return model(agent, state)(_, inputs, schema, images)
    return call


class MissionSwarm(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.s = Scenario(self.root, JPEG)

    def start(self, **overrides):
        self.rt = runtime(self.root, history_model, overrides=overrides)
        self.addCleanup(lambda: self.rt.close())
        self.rt.rag().seed()
        self.rt.rag().build_index()

    def command(self, sid, action, *refs):
        pending = wait(self.rt, sid, 'waiting_human')['pending_action']
        self.rt.resume_session(sid, dict(action_id=action, action=action, note='已核验', evidence_refs=list(refs),
            **{k: pending[k] for k in ('work_order_id', 'interrupt_id', 'expected_version')}))

    def test_broken_order_event_blocks_closure_until_repaired(self):
        self.start()
        s = self.s
        s.start()
        sid = self.rt.create_session(s.abnormal()['event_id'])
        wait(self.rt, sid, 'waiting_human')
        with self.rt.db(True) as db:
            row = db.execute("SELECT seq,payload FROM events WHERE sid=? AND type='workorder.created'",
                             (sid,)).fetchone()
            db.execute("UPDATE events SET payload='{' WHERE sid=? AND seq=?", (sid, row['seq']))
        with self.assertRaises(Conflict):
            s.send('actions', action='close')
        self.assertEqual(s.service.read(s.mid)['status'], 'active')
        with self.assertRaises(KeyError):
            s.service.read(s.mid, 'report')
        with self.rt.db(True) as db:
            db.execute('UPDATE events SET payload=? WHERE sid=? AND seq=?', (row['payload'], sid, row['seq']))
        s.service.mutate(*s.last)
        items = s.service.read(s.mid, 'report')['snapshot']['follow_ups']
        self.assertEqual([i['reason'] for i in items].count('maintenance'), 1)

    def test_independent_order_closure_race_and_feedback(self):
        s = self.s
        self.start()
        s.now = utc_now()
        s.start(KEY, 'P01', 'P03', 'P06')
        s.observe('P01', None)
        first, second = s.abnormal(), s.abnormal('P03')
        self.assertEqual(second['coverage'], dict(covered=3, planned=4, missed=1))
        with ThreadPoolExecutor(3) as pool:
            a, b, retry = list(pool.map(self.rt.create_session,
                                        [first['event_id'], second['event_id'], first['event_id']]))
        self.assertEqual(a, retry)
        self.assertNotEqual(a, b)
        for sid in (a, b):
            wait(self.rt, sid, 'waiting_human')
        with self.assertRaises(Conflict):
            s.send('actions', action='close')
        s.now = utc_now()
        with ThreadPoolExecutor(2) as pool:
            approval = pool.submit(self.command, a, 'approve')
            closed = pool.submit(s.send, 'actions', action='close', reason='出口未到达')
            approval.result()
            receipt = closed.result()
        original = s.service.read(s.mid, 'report')
        self.assertEqual(receipt['report_sha256'], original['sha256'])
        snapshot = original['snapshot']
        self.assertEqual(snapshot['missed_targets'], ['P06'])
        self.assertEqual(len(snapshot['follow_ups']), 5)
        order = snapshot['incidents'][0]['order']
        self.assertIn((order['version'], order['status']), [(1,'draft'), (2,'approved')])
        self.command(a, 'acknowledge')
        wait(self.rt, a, 'waiting_human')
        with self.assertRaises(ValueError):
            self.command(a, 'feedback', capture(s.store))
        s.now = utc_now()
        ref = s.send('captures', target_id=KEY, event_id=first['event_id'])['evidence_id']
        self.assertIsNone(s.store.get(ref, authorized=False))
        self.command(a, 'feedback', ref)
        self.command(a, 'accept')
        wait(self.rt, a, 'completed')
        live = s.service.read(s.mid)
        self.assertTrue(live['incidents'][0]['order']['accepted'])
        self.assertEqual(live['incidents'][0]['report']['report_id'], 'RPT-'+a)
        self.assertEqual(live['incidents'][1]['order']['status'], 'draft')
        self.assertEqual(live['hazard_verification'], 'unverified')
        self.assertEqual(s.service.read(s.mid, 'report'), original)
        self.assertEqual(len(s.service.read(resource='follow-ups')['follow_ups']), 5)

    def test_temporal_scope_registry_and_recovery(self):
        self.start()
        s = self.s
        s.start()
        previous = s.abnormal()
        s.send('actions', action='close')
        s.now = CURRENT
        s.start()
        item = s.abnormal()
        run = self.rt.run
        def interrupted(node, state, fn):
            result = run(node, state, fn)
            if node == 'sense' and state['messages'][-1]['kind'] == 'evidence_request':
                raise RuntimeError('lost checkpoint')
            return result
        with patch.object(self.rt, 'run', interrupted):
            sid = self.rt.create_session(item['event_id'])
            wait(self.rt, sid, 'failed')
        self.rt.close()
        self.rt = runtime(self.root, history_model)
        self.assertEqual(self.rt.create_session(item['event_id']), sid)
        self.rt.control(sid, 'retry')
        session = wait(self.rt, sid, 'waiting_human')
        self.assertEqual(session['mission_binding']['mission_id'], s.mid)
        events = [e for e in self.rt.events(sid, 0) if e['payload'].get('tool') == 'mission.history']
        self.assertEqual([e['type'] for e in events], ['tool.started', 'tool.completed'])
        data = events[-1]['payload']['data']
        self.assertTrue(data['recurrence']['recurring'])
        self.assertTrue(data['outstanding_follow_up'])
        self.assertNotIn(previous['evidence_id'], str(data))
        self.assertIs(data['outstanding_work'], False)
        state = self.rt.graph.get_state({'configurable': {'thread_id': sid}}).values
        later = self.rt.create_session(previous['event_id'])
        wait(self.rt, later, 'waiting_human')
        self.assertEqual(data, agent_history(self.rt, state))
        with self.assertRaises(ValueError):
            agent_history(self.rt, dict(state, location='P05'))
        message = next(m for m in state['messages'] if m['kind'] == 'evidence_request')
        ctx = Context(state, 'sense', Message(**message))
        self.assertEqual(self.rt.registry.invoke(ctx, Request('mission.history', {'mission_id': s.mid})).outcome,
                         'invalid_arguments')
        for field, fake in [('evidence_refs', previous['evidence_id']), ('knowledge_refs', 'mission.history')]:
            plan = dict(session['work_order']['plan'], **{field: [fake]})
            with self.assertRaises(ContractError):
                validate_plan(plan, {item['evidence_id']: dict(fixture=True)},
                              {session['work_order']['plan']['knowledge_refs'][0]: dict(fixture=True)})

    def test_history_wire_revocation_between_attempts(self):
        endpoint = 'https://example.invalid'
        self.start(**{'model.analysis_model':'synthetic', 'model.base_url':endpoint, 'model.trusted_base_url':endpoint,
                      'privacy.allow_operational_history':True, 'model.max_retries':1})
        s = self.s
        s.start()
        s.observe()
        s.now = CURRENT
        s.start()
        sid = self.rt.create_session(s.abnormal()['event_id'])
        wait(self.rt, sid, 'waiting_human')
        state = self.rt.graph.get_state({'configurable': {'thread_id': sid}}).values
        result = next(t for t in state['tool_results'] if t['tool'] == 'mission.history')
        inputs = dict(operational_results=[result], latest_message={'operational_result':result},
                      nested=[result['data'], result['data']['recurrence'], dict(messages=state['messages'])])
        def audit(kind, _):
            if kind == 'failed':
                self.rt.settings = load(self.root, {}, {'model.base_url': endpoint, 'model.trusted_base_url': endpoint})
        opener = Mock(side_effect=TimeoutError())
        with patch.object(self.rt, 'models', None):
            provider = self.rt.model('analysis', state)
        provider.audit, provider.open = audit, opener
        with self.assertRaises(ModelError), patch('agent_runtime.provider.time.sleep'):
            provider('test', inputs, object_schema(), {})
        first, second = [json.loads(b''.join(call.args[0].data))['messages'][1]['content'][0]['text']
                         for call in opener.call_args_list]
        self.assertEqual(first.count('distinct_missions'), 1)
        self.assertNotIn(START[:10], second)
        self.assertNotIn('private inspection note', first+second)
        changed = 'https://other.invalid'
        self.rt.settings = load(self.root, {}, {'model.base_url':changed, 'model.trusted_base_url':changed,
                                                'privacy.allow_operational_history':True})
        with self.assertRaisesRegex(ModelError, 'data_policy_denied'):
            provider('test', inputs, object_schema(), {})
        self.assertEqual(opener.call_count, 2)
        proposal = dict(state['messages'][-1]['payload']['plan'], findings=['historical date '+START])
        with projection(self.rt, state, {'plan': proposal, 'receipts': [], 'alias': [result]}) as safe:
            self.assertNotIn(START[:10], str(safe))
            self.assertEqual(safe['plan']['evidence_refs'], proposal['evidence_refs'])

    def test_cancel_history_read(self):
        self.start()
        self.s.start()
        event = self.s.abnormal()['event_id']
        entered, release = Event(), Event()
        def slow(*args):
            entered.set()
            release.wait(4)
            return agent_history(*args)
        with patch('agent_runtime.tools.adapters.agent_history', slow):
            sid = self.rt.create_session(event)
            try:
                self.assertTrue(entered.wait(4))
                self.rt.control(sid, 'cancel')
            finally:
                release.set()
            self.rt.pool.shutdown(wait=True)
        calls = [e for e in self.rt.events(sid, 0) if e['payload'].get('tool') == 'mission.history']
        self.assertEqual([e['type'] for e in calls], ['tool.started','tool.failed'])
        self.assertNotIn('recurrence', str(calls))

    def test_pinned_sensor_and_spatial_comparisons(self):
        s = self.s
        path = self.root / 'map.json'
        self.start(**{'sensors.enabled': True, 'spatial.dataset_path':str(path)})
        s.service.settings = self.rt.settings
        refs = []
        with patch.object(s, 'capture', side_effect=lambda: Capture('image/jpeg', JPEG, s.now, s.now, None, PHOTO_TIME)), \
                patch.object(self.rt, 'schedule'):
            for now in (START, CURRENT):
                s.now = now
                s.start('P04-CAB')
                item = s.abnormal('P04-CAB')
                refs.append(item['evidence_id'])
                scope = binding_for(s.store.get(refs[-1]))
                path.write_text(json.dumps(fixture(scope)))
                batch = sensor_fixture(scope)
                if now == CURRENT:
                    next(o for o in batch['observations'] if o['observation_id']=='SN-I2')['quality']='invalid'
                self.rt.sensors.import_bytes(json.dumps(batch).encode())
                self.rt.create_session(item['event_id'])
        def compare():
            return s.service.read(s.mid, 'history', target_id='P04-CAB', current_evidence_id=refs[1],
                                  previous_evidence_id=refs[0])['comparison']
        pair = compare()
        self.assertTrue(pair['current']['operations']['spatial']['available'])
        self.assertFalse(pair['previous']['operations']['spatial']['available'])
        valid = {r['current']['observation_id']:r for r in pair['measurements']}
        self.assertEqual({r['current']['asset_id'] for r in pair['measurements']}, {'P04-CAB'})
        self.assertIn('SN-I1', valid)
        self.assertNotIn('SN-I2', valid)
        for key in ('batch_digest','event_id'):
            self.assertNotEqual(valid['SN-I1']['current'][key],valid['SN-I1']['previous'][key])
        path.unlink()
        self.assertFalse(compare()['current']['operations']['spatial']['available'])
