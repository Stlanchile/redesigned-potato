"""Authenticated loopback checks over the real runtime and synthetic P04 incident."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr
from http.client import HTTPConnection
from io import StringIO
import json
import sqlite3
import threading
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

import test_incident_closed_loop as joint
import test_runtime_readiness as readiness
from agent_runtime.overview_evidence import Evidence
from agent_runtime.provider import ModelError
from test_swarm_runtime import wait


ROLES = ['sense', 'analysis', 'handle', 'summarize']
UNKNOWN = 'swarm/sessions/SWARM-' + '0' * 32
ROUTES = ('agents', 'agents/status', UNKNOWN + '/overview', UNKNOWN + '/timeline')


class Access(unittest.TestCase):
    listener = readiness.Readiness.listener
    get = readiness.Readiness.get

    def test_t01_disabled_and_empty(self):
        self.listener(False, **{'swarm.enabled': False})
        self.assertEqual(self.get('health', headers={}), {'status': 'ok'})
        for path in ROUTES:
            self.get(path, 403, {})
        self.assertEqual([a['id'] for a in self.get('agents')['agents']], ROLES)
        for path in ROUTES[1:]:
            self.get(path, 503)
        self.listener()
        status = self.get('agents/status')
        self.assertEqual(status['total_sessions'], 0)
        self.assertEqual(len(status['session_counts']), 8)
        self.assertEqual(set(status['session_counts'].values()), {0})
        self.assertEqual([a['running_sessions'] for a in status['agents']], [0] * 4)
        self.assertEqual(status['pending_items'], [])
        self.assertFalse(status['pending_truncated'])
        self.app.swarm.close()
        self.get('agents/status', 503)

    def test_t10_auth_query_and_lock(self):
        self.listener()
        log = StringIO()
        with redirect_stderr(log):
            for path in ROUTES:
                self.get(path + '?sentinel=1', 403, {})
                self.get(path, 403, dict(self.headers, Origin='https://invalid.example'))
                self.get(path + '?sentinel=1', 400)
            self.get('swarm/sessions/sentinel/overview', 400)
            self.get('swarm/sessions/sentinel/timeline', 403, {})
        self.assertNotIn('sentinel', log.getvalue())
        for path in ROUTES[2:]:
            self.get(path, 404)
        for query in ('after=', 'after=-1', 'after=1.0', 'after=1&after=1', 'limit=0', 'limit=101',
                      'after=9223372036854775808', 'after=+1', 'limit=1&limit=2', 'after=1&', 'a=1'):
            self.get(UNKNOWN + '/timeline?' + query, 400)
        with self.app.swarm.db() as db:
            db.execute('BEGIN EXCLUSIVE')
            for path in ROUTES[1:]:
                self.get(path, 503)
        self.get('agents/status')
        app = self.listener(**{'security.mode': 'local_trusted', 'security.operator_token': ''})
        for path in ROUTES:
            self.get(path, 403, {})
            self.get(path, 404 if path.startswith('swarm') else 200,
                     {'Referer': f'http://127.0.0.1:{app.server_port}/'})
        app = self.listener(**{'security.mode': 'session', 'security.session_secret': 's' * 32,
                               'security.login_password': 'test-password-only', 'security.secure_cookie': False})
        cookie = {'Cookie': 'rw_session=' + app.sessions.issue()}
        self.get('agents', headers=cookie)
        app.sessions.entries.clear()
        for path in ROUTES:
            self.get(path, 403, cookie)

    def test_read_budget_and_recovery(self):
        self.listener()
        # Expire the request's monotonic budget before the query and then during projection.
        with patch('roadwatch_app.transport.time') as clock:
            clock.monotonic.return_value = time.monotonic() - 1
            self.get('agents/status', 503)
        with patch('agent_runtime.overview.time') as clock:
            clock.monotonic.return_value = time.monotonic() + 1
            self.get('agents/status', 503)
        self.get('agents/status')

    def test_pending_priority(self):
        self.listener()
        with self.app.swarm.db(True) as db:
            for i in reversed(range(15)):
                status = ('waiting_human', 'needs_review', 'waiting_evidence')[i % 3]
                db.execute("INSERT INTO sessions(id,incident,status) VALUES(?,?,?)",
                           (f'SWARM-{i:032x}', f'EVT-API-{i:012X}', status))
        result = self.get('agents/status')
        self.assertEqual(result['human_pending_count'], 15)
        self.assertTrue(result['pending_truncated'])
        self.assertEqual([int(i['session_id'][6:], 16) for i in result['pending_items']],
                         [1,4,7,10,13,2,5,8,11,14])


class Journey(unittest.TestCase):
    setUp = joint.Joint.setUp
    api = joint.Joint.api
    report = joint.Joint.report
    send = joint.Joint.send
    photo = joint.Joint.photo
    counts = joint.Joint.counts
    execute = joint.Joint.execute
    start = joint.Joint.start

    def path_for(self, suffix='', sid=None):
        return 'swarm/sessions/' + (sid or self.sid) + suffix

    def overview(self, sid=None):
        result = self.api(self.path_for('/overview', sid))
        self.assertEqual([a['id'] for a in result['agents']], ROLES)
        self.assertNotIn('sentinel', json.dumps(result))
        if result['status'] != 'running':
            self.assertIsNone(result['active_agent'])
        return result

    def stable(self, status):
        wait(self.rt, self.sid, status)
        current = self.api(self.path_for())
        result = self.overview()
        for key in ('status', 'mission_binding', 'incident_id', 'report_id', 'lesson_id'):
            self.assertEqual(result[key], current[key])
        pending = current['pending_action']
        self.assertEqual(result['pending_action'],
                         {k:v for k,v in pending.items() if k != 'reason'} if pending else None)
        self.assertEqual(set(result['next_step']['required_inputs']), set(pending['actions'] if pending else []))
        if current['work_order']:
            self.assertEqual(result['work_order']['version'], current['work_order_version'])
            for key in ('order_id', 'status'):
                self.assertEqual(result['work_order'][key], current['work_order'][key])
        else:
            self.assertIsNone(result['work_order'])
        return result

    def act(self, action, refs=()):
        pending = self.overview()['pending_action']
        self.assertIn(action, pending.pop('actions'))
        self.api(self.path_for('/actions'), dict(pending, action=action, action_id=uuid4().hex,
                 evidence_refs=list(refs), note='sentinel-private'), (202,))

    def timeline(self, after=0, limit=100):
        page = self.api(self.path_for(f'/timeline?after={after}&limit={limit}'))
        self.assertNotIn('sentinel', json.dumps(page))
        self.assertGreaterEqual(page['next_after'], after)
        self.assertLessEqual(len(page['items']), limit)
        return page

    def create(self, conflict=False):
        self.report()
        self.rt.sensors.import_bytes(joint.sample(self.record, conflict))
        self.sid = self.api('swarm/sessions', dict(incident_id=self.event))['session_id']
        return self.sid

    def test_t02_roles_and_t04_return(self):
        visited = []
        invoke = self.rt.run

        def observe(name, state, fn):
            def in_turn():
                current = self.overview(state['session_id'])
                self.assertEqual(current['current_step'], name)
                self.assertEqual(current['active_agent'], name if name in ROLES else None)
                visited.append(name)
                return fn()
            return invoke(name, state, in_turn)

        self.enterContext(patch.object(self.rt, 'run', observe))
        self.create()
        initial = self.stable('waiting_human')
        self.assertEqual(initial['assessment']['finding'], 'corroborated')
        self.assertEqual(initial['initial_risk'], 'medium')
        self.assertEqual(initial['assessment']['severity'], 'low')
        self.assertTrue(initial['assessment']['knowledge_refs'])
        self.assertEqual([k['id'] for k in initial['evidence']['knowledge'] if k['usage']=='cited'],
                         initial['assessment']['knowledge_refs'])
        self.assertEqual(self.counts(), (0, 0))
        for version, action in enumerate(('approve', 'acknowledge', 'feedback', 'return_for_followup',
                                          'feedback', 'accept'), 1):
            current = self.stable('waiting_human')
            self.assertEqual(current['work_order']['version'], version)
            self.assertEqual(current['work_order']['order_id'], initial['work_order']['order_id'])
            self.assertFalse(current['work_order']['accepted'])
            if version == 2:
                self.assertEqual(current['pending_action']['actions'], ['acknowledge', 'request_review'])
            if version == 3:
                operation = self.execute()
                self.assertEqual(self.api('device-operations/' + operation['operation_id'])['state'], 'verified')
            self.act(action, [self.photo(1 if version == 3 else 2)] if action == 'feedback' else [])
        final = self.stable('completed')
        self.assertTrue(set(ROLES + ['rag', 'human', 'submit_lesson']) <= set(visited))
        self.assertTrue(all(a['state']=='completed' for a in final['agents']))
        self.assertEqual(final['work_order']['version'], 7)
        self.assertTrue(final['work_order']['accepted'])
        self.assertTrue(final['report_available'] and final['lesson_id'])
        self.assertEqual(self.api(self.path[:-1])['hazard_verification'], 'unverified')
        self.assertEqual((final['device_verification'], final['hazard_verification']), ('unknown', 'unknown'))
        self.assertEqual(sum(p['usage']=='receipt' for p in final['evidence']['photos']), 2)
        items = self.timeline()['items']
        self.assertEqual([i['version'] for i in items if 'version' in i], list(range(1, 8)))
        self.assertEqual([i['action'] for i in items if 'action' in i].count('feedback'), 2)
        self.assertEqual([i['type'] for i in items][-3:],
                         ['report.created', 'lesson.pending_review', 'session.completed'])

    def test_t03_conflict(self):
        self.create(True)
        result = self.stable('needs_review')
        assessment = result['assessment']
        self.assertEqual((assessment['finding'], assessment['severity']), ('conflict','unassessed'))
        rows = [x for x in result['evidence']['sensors'] if x['usage']=='conflict']
        self.assertEqual({x['id']:x['value'] for x in rows}, {'SN-A1':'active','SN-A2':'clear'})
        self.assertEqual(len({x['source_id'] for x in rows}), 2)
        self.assertEqual(len({x['observed_at'] for x in rows}), 1)
        self.assertTrue(all(x['revision']==1 and x['asset_id']=='P04-CAB' for x in rows))
        self.assertTrue({'SN-A1','SN-A2'} <= set(assessment['evidence_refs']))
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (0,0))
        self.assertTrue(any(i['type']=='evidence.conflict' and set(i['evidence_refs'])=={'SN-A1','SN-A2'}
                            for i in self.timeline()['items']))

    def test_knowledge_conflict_is_not_a_sensor_pair(self):
        with patch.object(self.rt.rag(), 'retrieve', return_value=dict(
                outcome='conflict', excerpts=[], matches=[])):
            self.create()
            result = self.stable('needs_review')
        self.assertEqual(result['assessment']['finding'], 'insufficient')
        gaps = result['evidence']['gaps']
        self.assertIn(dict(kind='knowledge_conflict', source='knowledge', evidence_refs=[]), gaps)
        self.assertNotIn('conflict', [g['kind'] for g in gaps])
        items = self.timeline()['items']
        self.assertTrue(any(i['type']=='knowledge.unavailable' for i in items))
        self.assertFalse(any(i['type']=='evidence.conflict' for i in items))

    def test_t05_photo_and_review(self):
        self.rt.models = lambda *_: lambda *_: joint.model_output('evidence_request', dict(
            source='photo', question='sentinel-request', location=joint.POINT, start=joint.START, end=joint.PHOTO_TIME))
        self.create()
        step = self.stable('waiting_evidence')
        self.assertEqual(step['next_step']['required_inputs'],
                         {'supply_photo':['note','evidence_refs'], 'request_review':['note']})
        self.act('request_review')
        self.stable('needs_review')
        self.act('record_review')
        final = self.stable('completed')
        self.assertEqual(final['current_step'], 'review_closed')
        self.assertFalse(final['report_available'])
        self.assertIsNone(final['work_order'])
        self.timeline()

    def test_record_review_does_not_reactivate_prior_advice(self):
        self.report()
        self.rt.models = lambda name, state: lambda *_: joint.model_output(
            'no_action', dict(severity='low', evidence_refs=[state['evidence_id']], gaps=[]))
        self.sid = self.api('swarm/sessions', dict(incident_id=self.event))['session_id']
        waiting = self.stable('needs_review')['assessment']
        self.assertEqual((waiting['decision'], waiting['basis'], waiting['recorded_severity'],
                          waiting['severity']), ('no_action', 'historical', 'low', 'unassessed'))
        with patch.object(self.rt, 'schedule'):
            self.act('record_review')
            queued = self.stable('queued')
        self.rt.schedule(self.sid)
        closed = self.stable('completed')
        self.assertEqual(closed['current_step'], 'review_closed')
        for snapshot in (queued, closed):
            self.assertEqual(snapshot['assessment'], waiting)
            self.assertIsNone(snapshot['pending_action'])

    def test_t06_retry_same_watermark(self):
        def fail(*args):
            raise ModelError('sentinel-error')
        self.rt.models = lambda *_: fail
        self.create()
        failed = self.stable('failed')
        self.assertEqual(failed['agents'][1]['state'], 'failed')
        self.rt.models = joint.model
        with patch.object(self.rt, 'schedule'):
            self.api(self.path_for('/retry'), {}, (202,))
            queued = self.stable('queued')
            self.assertEqual(queued['last_sequence'], failed['last_sequence'])
            self.assertEqual(queued['current_step'], 'queued')
        self.rt.schedule(self.sid)
        self.assertEqual(self.stable('waiting_human')['agents'][1]['state'], 'completed')
        self.assertIn('session.failed', [item['type'] for item in self.timeline()['items']])

    def test_t07_parallel_and_t06_late_cancellation(self):
        other = readiness.Readiness()
        self.addCleanup(other.doCleanups)
        other.listener()
        gates = {}
        finished = {}
        worker = self.rt.worker

        def track(sid):
            done = finished[sid] = threading.Event()
            try:
                worker(sid)
            finally:
                done.set()

        self.enterContext(patch.object(self.rt, 'worker', track))
        original = self.rt.run

        def pause(name, state, fn):
            def inside():
                entered, release = gates[state['incident_id'], name]
                entered.set()
                if not release.wait(10):
                    raise TimeoutError
                return fn()
            return original(name, state, inside if (state['incident_id'], name) in gates else fn)

        self.enterContext(patch.object(self.rt, 'run', pause))
        sessions = []
        for conflict in (False, True):
            self.report()
            self.rt.sensors.import_bytes(joint.sample(self.record, conflict))
            entered, release = gates[self.event, 'analysis'] = threading.Event(), threading.Event()
            self.addCleanup(release.set)
            if conflict:
                sensing, resume = gates[self.event, 'sense'] = threading.Event(), threading.Event()
                self.addCleanup(resume.set)
            sid = self.api('swarm/sessions', dict(incident_id=self.event))['session_id']
            if conflict:
                self.assertTrue(sensing.wait(5))
                self.assertEqual([a['running_sessions'] for a in self.api('agents/status')['agents']], [1, 1, 0, 0])
                resume.set()
            self.assertTrue(entered.wait(5))
            sessions.append((sid, release))
        first, second = sessions
        team = self.api('agents/status')
        self.assertEqual(team['agents'][1]['running_sessions'], 2)
        self.assertEqual(other.get('agents/status')['total_sessions'], 0)
        other.get(self.path_for('/overview', first[0]), 404)
        first[1].set()
        wait(self.rt, first[0], 'waiting_human')
        team = self.api('agents/status')
        self.assertEqual(team['agents'][1]['running_sessions'], 1)
        self.assertEqual(team['pending_items'][0]['session_id'], first[0])
        self.assertEqual(self.overview(second[0])['active_agent'], 'analysis')
        self.api(self.path_for('/cancel', second[0]), {}, (202,))
        second[1].set()
        self.assertTrue(finished[second[0]].wait(5))
        late = self.overview(second[0])
        self.assertEqual(late['status'], 'cancelled')
        self.assertEqual(late['agents'][1]['state'], 'interrupted')
        self.assertNotEqual(late['evidence']['photos'], self.overview(first[0])['evidence']['photos'])
        self.assertEqual(self.api('agents/status')['agents'][1]['running_sessions'], 0)

    def test_t08_long_history(self):
        with patch.object(self.rt, 'schedule'):
            self.create(True)
        with self.rt.db(True) as db:
            for i in range(255):
                self.rt.emit(db, self.sid, 'graph.updated', {'node':'sentinel'})
        self.rt.schedule(self.sid)
        current = self.stable('needs_review')
        self.assertEqual(current['assessment']['finding'], 'conflict')
        self.assertGreater(current['last_sequence'], 250)
        original = self.timeline()
        self.assertGreater(next(i['sequence'] for i in original['items'] if i['type']=='evidence.conflict'), 200)
        with self.rt.db(True) as db:
            for kind in ('agent.message', 'approval.required'):
                payload, = db.execute('SELECT payload FROM events WHERE sid=? AND type=? ORDER BY seq DESC LIMIT 1',
                                      (self.sid, kind)).fetchone()
                self.rt.emit(db, self.sid, kind, json.loads(payload))
            self.rt.emit(db, self.sid, 'model.started', {'model':'sentinel'})
        cursor, items = 0, []
        for _ in range(len(original['items']) + 1):
            page = self.timeline(cursor, 1)
            items.extend(page['items'])
            self.assertGreater(page['next_after'], cursor)
            cursor = page['next_after']
            if not page['has_more']:
                break
        self.assertEqual(items, original['items'])
        self.assertEqual(self.timeline(current['last_sequence'])['next_after'], cursor)
        self.assertFalse(self.timeline(cursor)['items'])
        self.assertEqual(self.timeline(2**63-1)['next_after'], 2**63-1)
        self.act('record_review')
        self.stable('completed')
        # Resume raw SSE from the overview watermark, then use Last-Event-ID on
        # reconnect. The filtered business cursor may already be further ahead.
        for offset in (0, 1):
            headers = self.headers.copy()
            if offset:
                headers['Last-Event-ID'] = str(current['last_sequence'] + offset)
            with closing(HTTPConnection('127.0.0.1', self.app.server_port, timeout=5)) as conn:
                path = self.path_for('/stream?after=' + str(current['last_sequence']))
                conn.request('GET', '/api/' + path, headers=headers)
                with conn.getresponse() as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.readline().decode().strip(), f"id: {current['last_sequence']+offset+1}")
        added = self.timeline(cursor)
        self.assertEqual(added['items'][-1]['type'], 'session.completed')
        self.assertEqual(items + added['items'], self.timeline()['items'])

    def test_t09_committed_turn_and_restart(self):
        run = self.rt.run
        def interrupted(name, state, fn):
            result = run(name, state, fn)
            if name == 'handle':
                raise RuntimeError('sentinel-after-commit')
            return result

        with patch.object(self.rt, 'run', interrupted):
            self.create()
            self.assertEqual(self.stable('failed')['work_order']['version'], 1)
        self.restart()
        self.api(self.path_for('/retry'), {}, (202,))
        result = self.stable('waiting_human')
        page = self.timeline()
        self.assertEqual(sum(i['type']=='workorder.created' for i in page['items']), 1)
        self.restart()
        before = self.stable('waiting_human')
        self.assertEqual(before, dict(result, as_of=before['as_of']))
        self.assertEqual(self.timeline(), page)
        with self.rt.db(True) as db:
            db.execute("UPDATE events SET payload='{}' WHERE sid=? AND type='session.created'", (self.sid,))
        self.assertEqual(self.overview()['provenance'], {'execution':None, 'evidence':None})

    def restart(self):
        prior = self.rt
        prior.close()
        self.rt = self.app.swarm = joint.Runtime(prior.path.parent, prior.evidence, prior.rag,
                                                  models=joint.model, settings=prior.settings, robot=self.app.robot)

    def test_t09_restart_before_checkpoint(self):
        # Drop the worker after the business commit, before graph.stream can
        # persist the result. No exception handler gets to write session.failed.
        class WorkerLost(BaseException):
            pass

        committed = threading.Event()
        run = self.rt.run

        def interrupted(name, state, fn):
            result = run(name, state, fn)
            if name == 'handle':
                committed.set()
                raise WorkerLost
            return result

        with patch.object(self.rt, 'run', interrupted):
            self.create()
            self.assertTrue(committed.wait(5))
            current = self.stable('running')
            self.assertEqual(current['work_order']['version'], 1)
            self.assertIsNone(current['active_agent'])
            self.restart()
        self.assertEqual(self.stable('waiting_human')['work_order']['version'], 1)
        events = self.timeline()['items']
        self.assertEqual(sum(i['type']=='workorder.created' for i in events), 1)
        self.assertEqual(sum(i['type']=='session.started' for i in events), 2)

    def test_t11_read_only_and_snapshot(self):
        self.create()
        self.stable('waiting_human')
        self.execute(3)

        def records():
            with self.rt.db() as db, sqlite3.connect(self.app.devices.path) as devices:
                return list(db.iterdump()), list(devices.iterdump()), self.counts()
        before = records()
        with (patch.object(self.rt, 'model') as model, patch.object(self.app.robot, 'capture') as capture,
              patch.object(self.rt.registry, 'invoke') as tool, ThreadPoolExecutor(5) as pool):
            list(pool.map(lambda _: (self.overview(), self.timeline(), self.api('agents/status')), range(10)))
            for service in (model, capture, tool):
                service.assert_not_called()
        self.assertEqual(before, records())
        # Pause the writer after replacing the order and before committing that transaction.
        emit = self.rt.emit
        entered, release = threading.Event(), threading.Event()

        def hold(db, sid, kind, payload):
            emit(db, sid, kind, payload)
            if kind == 'workorder.updated':
                entered.set()
                if not release.wait(10):
                    raise TimeoutError

        with patch.object(self.rt, 'emit', hold):
            try:
                self.act('approve')
                self.assertTrue(entered.wait(5))
                during = self.overview()
                self.assertEqual(during['work_order']['version'], 1)
                self.assertIsNone(during['pending_action'])
                self.assertEqual(during['active_agent'], 'handle')
                self.assertEqual(during['last_sequence'], self.timeline()['last_sequence'])
            finally:
                release.set()
        committed = self.stable('waiting_human')
        self.assertEqual(committed['work_order']['version'], 2)
        self.assertEqual(committed['pending_action']['expected_version'], 2)
        self.assertEqual(self.counts(), (0,0))

    def test_reassessment_and_repeated_sensor_ids(self):
        first = self.create(True)
        self.stable('needs_review')
        with patch.object(self.rt, 'schedule'):
            self.act('reassess')
            self.assertEqual(self.stable('queued')['assessment']['basis'], 'historical')
        self.rt.schedule(first)
        self.stable('needs_review')
        self.create()
        second = self.stable('waiting_human')
        for value, snapshot in [('clear', self.overview(first)), ('active', second)]:
            row, = [s for s in snapshot['evidence']['sensors'] if s['id']=='SN-A2']
            self.assertEqual(row['value'], value)

    def test_review_preserves_order_but_retires_plan(self):
        self.create()
        self.stable('waiting_human')
        self.rt.sensors.import_bytes(joint.sample(self.record, revision=2))
        joint.Joint.human(self, 'approve', expected=(409,))
        self.act('request_review')
        review = self.stable('needs_review')
        self.assertEqual(review['work_order']['version'], 2)
        self.assertEqual(review['assessment']['basis'], 'historical')
        self.assertEqual(review['assessment']['severity'], 'unassessed')
        self.assertEqual(review['pending_action']['actions'], ['record_review'])
        self.assertNotIn('expected_version', review['pending_action'])
        self.act('record_review')
        self.assertFalse(self.stable('completed')['work_order']['accepted'])

    def test_report_before_lesson(self):
        self.create()
        self.stable('waiting_human')
        for action in ('approve','acknowledge','feedback'):
            joint.Joint.human(self, action, [self.photo(1)] if action=='feedback' else [])
        with patch.object(self.rt.rag(), 'submit_lesson', side_effect=RuntimeError('sentinel')):
            self.act('accept')
            result = self.stable('failed')
        self.assertTrue(result['report_available'])
        self.assertIsNone(result['lesson_id'])
        self.api(self.path_for('/retry'), {}, (202,))
        self.assertTrue(self.stable('completed')['lesson_id'])
        self.assertEqual(sum(i['type']=='report.created' for i in self.timeline()['items']), 1)

    def test_reentry_support_and_orphaned_start(self):
        with patch.object(self.rt, 'schedule'):
            self.create()
        def mark(kind, node, active=True):
            with self.rt.db(True) as db:
                db.execute("UPDATE sessions SET status='running',node_start=? WHERE id=?",
                           (1 if active else None, self.sid))
                self.rt.emit(db, self.sid, kind, {'agent':node})
            return self.overview()
        mark('session.started', None, False)
        self.assertIsNone(mark('agent.handoff','sense')['active_agent'])
        self.assertEqual(mark('agent.started','analysis')['active_agent'], 'analysis')
        self.assertIsNone(mark('agent.completed','analysis')['active_agent'])
        self.assertEqual(mark('agent.started','analysis')['active_agent'], 'analysis')
        self.assertEqual(mark('agent.started','rag')['current_step'], 'rag')
        self.assertEqual(self.api('agents/status')['agents'][1]['running_sessions'], 0)
        self.assertIsNone(mark('agent.started','sense', False)['active_agent'])
        self.assertIsNone(mark('session.started', None)['active_agent'])
        self.assertEqual(sum(a['running_sessions'] for a in self.api('agents/status')['agents']), 0)

    def test_t10_sanitization_and_fail_closed(self):
        self.create()
        self.stable('waiting_human')
        with self.rt.db(True) as db:
            db.execute("""UPDATE messages SET body=json_set(body,'$.payload.excerpts[0].text','sentinel-knowledge')
                          WHERE sid=? AND json_extract(body,'$.kind')='knowledge_result'""", (self.sid,))
            db.execute("""UPDATE events SET payload=json_set(payload,'$.text','sentinel-message',
                          '$.payload.excerpts[0].text','sentinel-knowledge') WHERE sid=? AND type='agent.message'
                          AND json_extract(payload,'$.kind')='knowledge_result'""", (self.sid,))
            db.execute("""UPDATE sessions SET pending=json_set(pending,'$.reason','sentinel-reason') WHERE id=?""",
                       (self.sid,))
        self.overview()
        self.timeline()
        with self.rt.db(True) as db:
            db.execute("UPDATE sessions SET pending=json_set(pending,'$.expected_version',123) WHERE id=?",
                       (self.sid,))
        error = self.api(self.path_for('/overview'), expected=(503,))
        self.assertNotIn('sentinel', json.dumps(error))
        with self.rt.db(True) as db:
            db.execute("UPDATE sessions SET status='sentinel' WHERE id=?", (self.sid,))
        self.assertEqual(self.api('agents/status', expected=(503,)), error)

    def test_t08_duplicate_order_and_mid_page_append(self):
        self.create()
        original = self.stable('waiting_human')
        with self.rt.db(True) as db:
            body, = db.execute('SELECT body FROM orders WHERE sid=?', (self.sid,)).fetchone()
            self.rt.emit(db, self.sid, 'workorder.updated', json.loads(body))
        first = self.timeline(limit=1)
        self.act('approve')
        self.stable('waiting_human')
        rest = self.timeline(first['next_after'])
        self.assertEqual(first['items'] + rest['items'], self.timeline()['items'])
        self.assertEqual([i['version'] for i in rest['items'] if 'version' in i], [1, 2])
        self.assertGreater(rest['last_sequence'], original['last_sequence'])

    def test_corrupt_pending_action(self):
        self.create()
        self.stable('waiting_human')
        with self.rt.db(True) as db:
            db.execute("""UPDATE sessions SET pending=json_set(pending,'$.actions',json('["accept"]'))
                       WHERE id=?""", (self.sid,))
        self.api(self.path_for('/overview'), expected=(503,))

    def test_legacy_partial_journal(self):
        self.create()
        self.stable('waiting_human')
        with self.rt.db(True) as db:
            db.execute("""DELETE FROM events WHERE sid=? AND type IN ('agent.started','agent.completed')
                          AND json_extract(payload,'$.agent')='analysis'""", (self.sid,))
            db.execute("""UPDATE messages SET body=json_remove(body,'$.payload.excerpts[0].version')
                          WHERE sid=? AND json_extract(body,'$.kind')='knowledge_result'""", (self.sid,))
        view = self.overview()
        self.assertEqual(view['agents'][1]['state'], 'unknown')
        self.assertEqual(view['assessment']['basis'], 'historical')
        self.assertIsNone(view['evidence']['knowledge'][0]['version'])


class EvidenceLimits(unittest.TestCase):
    def test_priority_and_bounded_references(self):
        facts = Evidence({'evidence_id': 'EV-'+'A'*32})
        facts.photos.update({f'EV-{i:032X}':'observed' for i in range(80)})
        facts.sensors = {key:dict(id=key,status='available') for key in ('SN-A1','SN-A2')}
        facts.pairs['SN-A1','SN-A2'] = 'conflict'
        facts.knowledge = {f'KB-{i}':dict(id=f'KB-{i}',document_id=f'KB-{i}',version='1') for i in range(20)}
        for key in facts.photos:
            facts.gap('stale', [key])
        facts.gap('conflict', ['SN-A1','SN-A2'])
        facts.decision = dict(decision='needs_review', recorded_severity='low',
                              knowledge_refs=['KB-19'], evidence_refs=['EV-'+f'{79:032X}'])
        evidence, assessment = facts.project('needs_review')
        self.assertTrue(evidence['truncated'])
        self.assertEqual(len(evidence['photos']) + len(evidence['sensors']), 64)
        self.assertEqual(len(evidence['gaps']), 16)
        self.assertEqual(len(evidence['knowledge']), 16)
        self.assertEqual(evidence['knowledge'][0]['id'], 'KB-19')
        self.assertEqual(evidence['gaps'][0]['kind'], 'conflict')
        self.assertEqual(len(assessment['evidence_refs']), 3)

    def test_only_committed_independent_pairs_count(self):
        for kind in ('incompatible','unaligned','unresolved','shared_source','transition'):
            facts = Evidence({})
            refs = ['SN-A1','SN-A2']
            facts.sensors = {key:dict(id=key,status='available') for key in refs}
            facts.tool(dict(data=dict(comparisons=[dict(kind=kind,evidence_refs=refs)])))
            facts.decision = dict(decision='plan', recorded_severity='low', evidence_refs=refs, knowledge_refs=[])
            evidence, assessment = facts.project('waiting_human')
            self.assertNotIn(assessment['finding'], ('conflict', 'corroborated'))
            if kind != 'transition':
                self.assertIn(kind, [g['kind'] for g in evidence['gaps']])
