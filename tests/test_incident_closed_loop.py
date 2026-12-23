import json
import sqlite3
import tempfile
import unittest
from functools import partial
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

from agent_runtime.runtime import Runtime
from http_support import running, json_request, request
from indicator_sample import indicator
from mock_robot import MockRobot
from roadwatch_config import load
from roadwatch_rag import RagStore
from roadwatch_sensors.fixture import fixture
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, START
from robot_gateway import RobotConfig
from server import RoadWatchServer
from test_incident_agents import model_output
from test_roadwatch_rag import FixtureEmbedder
from test_swarm_runtime import wait

POINT = 'P04-SENSOR'
TIP = '补拍 P04-SENSOR 点位标识与机柜指示灯同框照片，便于核对设备归属及处置后的实际状态。'


def model(name, state):
    def answer(_, inputs, schema, images):
        if name == 'summarize':
            return dict(overview='演练已验收', lesson=dict(title='复拍核查', body=TIP,
                        evidence_refs=[state['evidence_id']]))
        checks = [('environment', 'temperature@P04-SENSOR'), ('electricity', 'alarm@P04-CAB')]
        n = len(inputs['previous_evidence_requests'])
        if n < len(checks):
            source, question = checks[n]
            return model_output('evidence_request', dict(source=source, question=question,
                                location=POINT, start=START, end=PHOTO_TIME))
        if not inputs['knowledge']:
            return model_output('knowledge_request', dict(query='配电'))
        return model_output('plan', dict(severity='low', gaps=[], findings=['现场复核模拟告警'],
            evidence_refs=[o['id'] for o in inputs['observations']],
            knowledge_refs=[inputs['knowledge'][0]['id']],
            steps=[dict(id='verify', action='检查', owner_role='值班席', completion_check='照片')]))
    return answer


def sample(record, conflict=False, revision=1):
    batch = fixture(binding_for(record), revision)
    batch['observations'] = [o for o in batch['observations'] if o['observation_id'] in
                             ('SN-A1', 'SN-A2', 'SN-T1')]
    if conflict:
        batch['observations'][1]['value'] = 'clear'
    return json.dumps(batch).encode()


class Joint(unittest.TestCase):
    def setUp(self, *, port=0, dashboard_mode='bundled'):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.robot = robot = self.enterContext(running(MockRobot(scenario="png")))
        self.images = [indicator(stage) for stage in range(3)]
        robot.image = self.images[0]
        settings = load(root, {}, {
            'security.mode': 'session', 'security.secure_cookie': False,
            'security.session_secret': uuid4().hex, 'security.login_password': 'roadwatch-mock-only',
            'server.port': port, 'server.dashboard_mode': dashboard_mode,
            'robot.enabled': True, 'robot.source': 'mock',
            'robot.base_url': f'http://127.0.0.1:{robot.server_port}', 'swarm.enabled': True,
            'model.base_url': 'http://127.0.0.1:1', 'model.analysis_model': 'fixture',
            'model.summarize_model': 'fixture', 'sensors.enabled': True,
            'langgraph.max_evidence_rounds': 4})
        rag = RagStore(settings['rag.db_path'], FixtureEmbedder())
        rag.seed()
        rag.build_index()
        with patch('agent_runtime.runtime.Runtime', partial(Runtime, models=model)):
            app = RoadWatchServer(('127.0.0.1', port), RobotConfig.from_env(settings),
                                  rag_store=rag, settings=settings, simulate_devices=True)
        self.app = self.enterContext(running(app))
        self.rt = app.swarm
        self.headers = {'Origin': f'http://127.0.0.1:{app.server_port}',
                        'X-RoadWatch-Capture': '1'}
        status, headers, _ = request(app, 'POST', '/auth/login', self.headers, b'password=roadwatch-mock-only')
        self.assertEqual(status, 303)
        self.headers['Cookie'] = headers['Set-Cookie'].split(';')[0]
        app.devices.adapter = Mock(wraps=app.devices.adapter)
        capture = app.robot.capture
        self.photos = []
        def take(*args, **kwargs):
            from dataclasses import replace
            photo = capture(*args, **kwargs)
            self.photos.append(photo)
            return replace(photo, source_capture_time=PHOTO_TIME)
        app.robot.capture = take

    def api(self, path, data=None, expected=(200, 201)):
        status, result = json_request(self.app, 'GET' if data is None else 'POST',
                                      '/api/' + path, data, **self.headers)
        self.assertIn(status, expected, result)
        return result

    def send(self, route='', **fields):
        result = self.api(self.path + route, dict(action_id=uuid4().hex,
                          expected_revision=self.rev, **fields))
        self.rev = result['revision']
        return result

    def report(self, category='indicator_anomaly'):
        self.path, self.rev = 'missions', 0
        self.mid = self.send(mode='exercise', title='联合演练',
                             targets=[dict(target_id=POINT, requirement='检查')])['mission_id']
        self.path += '/' + self.mid + '/'
        self.send('actions', action='activate')
        photo = self.send('captures', target_id=POINT)
        obs = self.send('observations', target_id=POINT, observed_at=self.photos[-1].received_at,
                        note='演练', result='abnormal', category=category,
                        evidence_ids=[photo['evidence_id']])
        self.event = self.send('incidents', observation_id=obs['observation_id'],
                               evidence_id=photo['evidence_id'], risk_level='medium')['event_id']
        self.record = self.rt.evidence.incident_record(self.event)

    def start(self, conflict):
        self.rt.sensors.import_bytes(sample(self.record, conflict))
        self.sid = self.api('swarm/sessions', dict(incident_id=self.event))['session_id']
        return wait(self.rt, self.sid, 'needs_review' if conflict else 'waiting_human')

    def execute(self, stop=4, device_id='sim-success'):
        device = next(d for d in self.api('devices')['devices'] if d['device_id'] == device_id)
        op = self.api('device-operations', dict(action_id=uuid4().hex, device_id=device_id,
            expected_revision=device['revision'], incident_id=self.event,
            capability='set_indicator', parameters={'indicator': 'amber'}), (200, 201, 409))
        for action in ('submit', 'authorize', 'dispatch')[:stop-1]:
            if 'operation_id' not in op:
                break
            op = self.api('device-operations/' + op['operation_id'] + '/actions',
                          dict(action_id=uuid4().hex, action=action, expected_revision=op['revision']))
        return op

    def counts(self):
        with sqlite3.connect(self.app.devices.path) as db:
            count = db.execute("SELECT count(*) FROM commands c JOIN operations o ON "
                "json_extract(c.body,'$.operation_id')=o.id WHERE "
                "json_extract(o.body,'$.proposal.incident_id')=?", (self.event,)).fetchone()[0]
        return count, self.app.devices.adapter.execute.call_count

    def test_agreement(self):
        self.report()
        before = self.start(False)
        self.assertEqual(before['work_order_version'], 1)
        op = self.execute()
        self.assertEqual(op.get('state'), 'dispatched', op)
        self.assertEqual(self.counts(), (1, 1))
        self.assertEqual(self.rt.get_session(self.sid), before)

    def test_conflict(self):
        self.report()
        self.assertIsNone(self.start(True)['work_order'])
        op = self.execute()
        self.assertEqual((op.get('code'), *self.counts()), ('assessment_blocked', 0, 0))

    def test_prior_permissions(self):
        self.report()
        ops = [self.execute(n) for n in range(1, 4)]
        self.start(True)
        for op, action in zip(ops, ('submit', 'authorize', 'dispatch')):
            self.api('device-operations/' + op['operation_id'] + '/actions',
                     dict(action_id=uuid4().hex, action=action, expected_revision=op['revision']), (409,))
        self.assertEqual(self.counts(), (0, 0))

    def human(self, action, refs=(), expected=(202,)):
        current = self.rt.get_session(self.sid)
        pending = current['pending_action']
        self.assertIn(action, pending['actions'])
        data = dict(action_id=uuid4().hex, action=action, note='复拍仍异常' if action == 'return_for_followup' else '演练核查',
                    evidence_refs=list(refs), **{k: pending[k] for k in ('interrupt_id', 'expected_version', 'work_order_id')})
        self.api('swarm/sessions/' + self.sid + '/actions', data, expected)
        if 202 in expected:
            updated = wait(self.rt, self.sid, 'completed' if action == 'accept' else 'waiting_human')
            self.assertEqual(updated['work_order_version'], current['work_order_version'] + 1)
            self.assertEqual(updated['work_order']['order_id'], current['work_order']['order_id'])
            return updated

    def photo(self, index):
        self.robot.image = self.images[index]
        return self.send('captures', target_id=POINT, event_id=self.event)['evidence_id']

    def resolve_order(self):
        self.report()
        self.start(False)
        self.human('approve')
        self.human('acknowledge')
        op = self.execute()
        path = 'device-operations/' + op['operation_id']
        detail = self.api(path)
        self.assertEqual([e['state'] for e in detail['events'][3:]],
                         ['dispatched', 'acknowledged', 'readback_received', 'verified'])
        first = self.photo(1)
        self.human('feedback', [first])
        self.human('return_for_followup')
        self.human('feedback', [first], (400, 409))
        self.human('feedback', [self.photo(1)], (400, 409))
        self.human('feedback', [self.photo(2)])
        end = self.human('accept')
        self.assertEqual(end['work_order']['status'], 'resolved')
        self.assertEqual(self.api(path)['state'], 'verified')
        self.assertEqual(self.api(self.path[:-1])['hazard_verification'], 'unverified')
        self.assertTrue(end['lesson_id'])
        return end

    def test_rejected_lesson(self):
        end = self.resolve_order()
        self.rt.rag().review_lesson(end['lesson_id'], approve=False, reviewer='演练审核')
        self.send('actions', action='close')
        self.report()
        self.assertEqual(self.api(self.path + 'history?target_id=' + POINT)['precedents'], [])

    def test_return_and_accept(self):
        end = self.resolve_order()
        self.send('actions', action='close')
        self.report()
        history = self.path + 'history?target_id=' + POINT
        self.assertEqual(self.api(history)['precedents'], [])
        self.rt.rag().review_lesson(end['lesson_id'], approve=True, reviewer='演练审核')
        result = self.api(history)
        self.assertEqual([item['body'] for item in result['precedents']], [TIP])
        self.send('actions', action='choose_lesson', document_id=end['lesson_id'], version=1,
                  observation_id=result['observation_id'], adopt=True)
        self.assertEqual(self.api(self.path[:-1])['lesson_choices'][0]['returns'], ['复拍仍异常'])

        for category in ('other', 'electrical_anomaly'):
            self.report(category)
            self.assertEqual(self.api(self.path + 'history?target_id=' + POINT)['precedents'], [])

    def dispatch_request(self, op):
        return ('device-operations/' + op['operation_id'] + '/actions',
                dict(action_id=uuid4().hex, action='dispatch', expected_revision=op['revision']))

    def test_new_revision_wins_before_dispatch(self):
        self.report()
        self.start(False)
        op = self.execute(3)
        self.rt.sensors.import_bytes(sample(self.record, revision=2))
        path, data = self.dispatch_request(op)
        for _ in range(2):
            self.assertEqual(self.api(path, data, (409,))['code'], 'assessment_blocked')
        self.human('approve', expected=(409,))
        self.api(path, dict(data, action='revoke', action_id=uuid4().hex))
        self.assertEqual(self.counts(), (0, 0))

    def test_committed_intent_wins_before_import(self):
        self.report()
        self.start(False)
        op = self.execute(3)
        path, data = self.dispatch_request(op)
        deliver = self.app.devices._deliver

        def change_basis(intent):
            self.assertEqual(self.counts(), (1, 0))
            self.rt.sensors.import_bytes(sample(self.record, revision=2))
            deliver(intent)

        with patch.object(self.app.devices, '_deliver', change_basis):
            receipt = self.api(path, data)
        self.assertEqual(self.api(path, data), receipt)
        self.assertEqual(self.api(path, dict(data, action='revoke'), (409,))['code'], 'action_conflict')
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (1, 1))

    def test_unavailable_and_corrupt(self):
        self.report()
        self.rt.sensors.import_bytes(sample(self.record))
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.start(False)
        with patch.object(self.app.devices, 'assessment', None):
            self.assertEqual(self.execute()['code'], 'assessment_blocked')
        with self.rt.evidence._db(write=True) as db:
            db.execute("UPDATE sensor_batches_v1 SET original=x'00'")
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (0, 0))

    def test_correction_after_authorization(self):
        self.report()
        self.start(False)
        op = self.execute(3)
        self.send('observations', target_id=POINT, observed_at=self.photos[0].received_at,
                  note='更正', result='normal', supersedes=op['proposal']['context']['mission']['observation_id'])
        self.api(*self.dispatch_request(op), expected=(409,))
        self.human('approve', expected=(409,))
        self.assertEqual(self.counts(), (0, 0))

    def test_only_second_meter_differs(self):
        self.report()
        a, b = [json.loads(sample(self.record, flag)) for flag in (False, True)]
        second = next(r for r in b['observations'] if r['observation_id'] == 'SN-A2')
        self.assertEqual(second['value'], 'clear')
        second['value'] = 'active'
        self.assertEqual(a, b)

    def test_missing_batch_pre_upgrade(self):
        from roadwatch_missions.linkage import recover_links
        self.report()
        self.start(True)
        with self.rt.evidence._db(write=True) as db:
            db.execute('DELETE FROM mission_assessments_v1')
            db.execute('DELETE FROM sensor_observations_v1')
            db.execute('DELETE FROM sensor_batches_v1')
        with self.rt.db(True) as ops:
            recover_links(self.rt.evidence, ops)
        with patch.object(self.app.devices, 'assessment', None):
            self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (0, 0))

    def test_note_is_not_permission(self):
        self.report()
        pending = self.start(True)['pending_action']
        self.api('swarm/sessions/' + self.sid + '/actions',
                 dict(action_id=uuid4().hex, action='record_review', note='人工备注',
                      interrupt_id=pending['interrupt_id']), (202,))
        wait(self.rt, self.sid, 'completed')
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (0, 0))

    def test_import_between_pin_and_session_commit(self):
        self.report()
        original = self.rt.sensors.pin

        def after_pin(record):
            pin = original(record)
            self.rt.sensors.import_bytes(sample(record, revision=2))
            return pin

        with patch.object(self.rt.sensors, 'pin', after_pin):
            self.rt.sensors.import_bytes(sample(self.record))
            session = self.api("swarm/sessions", dict(incident_id=self.event))
            self.assertIsNone(wait(self.rt, session["session_id"], "needs_review")["work_order"])
        self.assertEqual(self.execute()['code'], 'assessment_blocked')
        self.assertEqual(self.counts(), (0, 0))

    def test_revoke_wins(self):
        self.report()
        self.start(False)
        path, data = self.dispatch_request(self.execute(3))
        self.api(path, dict(data, action='revoke', action_id=uuid4().hex))
        self.api(path, data, (409,))
        self.assertEqual(self.counts(), (0, 0))
