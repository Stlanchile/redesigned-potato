import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from http_support import json_request, running

from agent_runtime.graph import initial_state
from agent_runtime.knowledge import KnowledgeDenied, projection, scope
from agent_runtime.provider import Multimodal
from agent_runtime.runtime import Runtime, limits
from incident_agents.contracts import STRING, object_schema
from roadwatch_config import load
from roadwatch_evaluation.knowledge import ENDPOINT, permit, prepare
from roadwatch_evaluation.knowledge_workflow import DOCUMENT, action, build, decision
from roadwatch_evaluation.sensors import incident, stopped
from robot_gateway import RobotConfig
from server import RoadWatchServer


class Operational(unittest.TestCase):
    def test_provider_dispatch_serializes_revocation(self):
        import sqlite3
        from concurrent.futures import ThreadPoolExecutor
        from contextlib import closing
        from http.client import HTTPConnection
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import Event

        sending, release, received, respond = (Event() for _ in range(4))
        bodies = []

        class Endpoint(BaseHTTPRequestHandler):
            def do_POST(self):
                bodies.append(self.rfile.read(int(self.headers['Content-Length'])))
                received.set()
                if respond.wait(10):
                    self.send_response(503)
                    self.end_headers()

        send = HTTPConnection.send

        def pause(connection, data):
            if data.startswith(b'{"model":'):
                sending.set()
                if not release.wait(10):
                    raise TimeoutError
            return send(connection, data)

        server = self.enterContext(running(ThreadingHTTPServer(('127.0.0.1', 0), Endpoint)))
        endpoint = f'http://127.0.0.1:{server.server_port}/v1'
        self.settings = load(self.root, {}, {
            'model.base_url': endpoint, 'model.trusted_base_url': endpoint,
            'model.analysis_model': 'synthetic', 'model.max_retries': 1,
        })
        self.store.trusted['model'] = endpoint
        self.store.transition(self.key, 'permit', 'admin', 'loopback', purpose='model', endpoint=endpoint)
        self.start()
        state = self.state()
        refs = next(m['payload']['excerpts'] for m in state['messages'] if m['kind'] == 'knowledge_result')
        provider = Multimodal('analysis', Mock(), settings=self.settings,
                              project=lambda inputs: projection(self.rt, state, inputs))
        with patch.object(HTTPConnection, 'send', pause), ThreadPoolExecutor(2) as pool:
            job = pool.submit(provider, 'system', {'knowledge': refs}, object_schema(note=STRING), {})
            try:
                self.assertTrue(sending.wait(5))
                with closing(sqlite3.connect(self.store.path, timeout=0)) as db:
                    with self.assertRaisesRegex(sqlite3.OperationalError, 'locked'):
                        db.execute('BEGIN IMMEDIATE')
                release.set()
                self.assertTrue(received.wait(5))
                revoked = pool.submit(self.store.transition, self.key, 'revoke', 'admin', 'changed', purpose='model')
                revoked.result(timeout=3)
                self.assertFalse(job.done())
            finally:
                release.set()
                respond.set()
            with self.assertRaises(KnowledgeDenied):
                job.result(timeout=5)
        self.assertEqual(len(bodies), 1)
        content = json.loads(bodies[0])['messages'][1]['content'][0]['text']
        self.assertEqual(json.loads(content)['knowledge'][0]['text'], DOCUMENT['body'])

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.evidence, record, _ = incident(self.root, field=True)
        self.event = record['event_id']
        self.store, self.key = build(self.root, 'valid')
        self.settings = load(
            self.root,
            {},
            {
                'model.base_url': ENDPOINT,
                'model.trusted_base_url': ENDPOINT,
                'model.analysis_model': 'synthetic',
                'model.summarize_model': 'synthetic',
                'security.mode': 'local_trusted',
                'model.max_retries': 1,
            },
        )

    def start(self, scenario='valid'):
        def model(name, state):
            def choose(_, inputs, schema, images):
                if name == 'summarize':
                    self.summary = inputs
                    return dict(overview='验收', lesson=dict(
                        title='记录', body='复核图像', evidence_refs=[state['evidence_id']]))
                if not inputs['knowledge']:
                    kind, payload = 'knowledge_request', {'query': '红灯'}
                elif scenario == 'uncited':
                    cited, other = sorted(inputs['knowledge'], key=lambda item: item['id'], reverse=True)
                    kind, payload = decision(dict(inputs, knowledge=[cited]), 'valid')
                    payload['findings'] = [other['text']]
                    payload['steps'][0]['completion_check'] = other['text']
                elif scenario == 'contradiction':
                    kind = 'knowledge_conflict'
                    payload = dict(
                        severity='unassessed',
                        gaps=['两段说法不一致'],
                        evidence_refs=[],
                        knowledge_refs=[h['id'] for h in inputs['knowledge']],
                    )
                else:
                    kind, payload = decision(inputs, scenario)
                    if state['fixture']:
                        payload.pop('finding_support')
                        for step in payload['steps']:
                            step.pop('knowledge_refs')
                            step.pop('evidence_refs')
                return dict(result=dict(kind=kind, text='synthetic', payload=payload))

            return choose

        self.rt = Runtime(self.root / 'swarm', self.evidence, lambda: self.store, model, self.settings)
        self.addCleanup(self.rt.close)
        self.sid = self.rt.create_session(self.event)
        return stopped(self.rt, self.sid)

    def command(self, action):
        pending = self.rt.get_session(self.sid)['pending_action']
        return {
            **{k: pending[k] for k in ('expected_version', 'work_order_id', 'interrupt_id') if k in pending},
            'action_id': action,
            'action': action,
            'note': 'synthetic',
        }

    def state(self):
        with self.rt.db() as db:
            state = json.loads(self.rt.row(db, self.sid)['initial'])
        state['messages'] = self.rt.records(self.sid, 'messages')
        return state

    def test_withdrawn_after_enqueue_cannot_commit_approval(self):
        self.assertEqual(self.start()['status'], 'waiting_human')
        with patch.object(self.rt, 'schedule'):
            self.rt.resume_session(self.sid, self.command('approve'))
        self.store.transition(self.key, 'withdraw', 'admin', 'test')
        self.rt.schedule(self.sid)
        result = stopped(self.rt, self.sid)
        self.assertEqual(result['status'], 'needs_review')
        self.assertEqual(result['work_order']['status'], 'draft')
        self.assertEqual(result['pending_action']['actions'], ['record_review'])

    def test_agent_contradiction_preserves_both_references_and_authority(self):
        other = prepare(self.store, dict(DOCUMENT, document_id='ENG-OTHER', body='红灯图像记录示例二'))
        permit(self.store, other)
        result = self.start('contradiction')
        self.assertEqual(result['status'], 'needs_review')
        self.assertIsNone(result['work_order'])
        latest = self.rt.records(self.sid, 'messages')[-1]
        self.assertEqual(set(latest['payload']['knowledge_refs']), {self.key + '#s1', other + '#s1'})
        for key in (self.key, other):
            record = self.store.inspect(key)
            self.assertFalse(record['conflict'])
            self.assertEqual(record['status'], 'released')

    def test_incomplete_index_is_distinct_from_transmission_denial(self):
        with self.store._db(write=True) as db:
            db.execute('DELETE FROM knowledge_fts')
        self.assertEqual(self.start()['status'], 'needs_review')
        latest = self.rt.records(self.sid, 'messages')[-1]
        self.assertEqual(latest['payload']['gaps'], ['index_not_ready'])

    def test_409_retains_review_path_and_tool_events_exclude_text(self):
        self.assertEqual(self.start()['status'], 'waiting_human')
        events = self.rt.events(self.sid, 0)
        logs = [event['payload'] for event in events if event['type'].startswith(('tool.', 'model.'))]
        self.assertNotIn('红灯', str(logs))
        self.assertNotIn(DOCUMENT['source'], str(logs))
        self.store.transition(self.key, 'withdraw', 'admin', 'test')
        server = RoadWatchServer(
            ('127.0.0.1', 0), RobotConfig(), self.root / 'photos', self.store, self.settings
        )
        server.swarm = self.rt
        with running(server):
            url = '/api/swarm/sessions/' + self.sid + '/actions'
            headers = dict(Origin='http://127.0.0.1:' + str(server.server_port))
            self.assertEqual(json_request(server, 'POST', url, self.command('approve'), **headers)[0], 409)
            self.assertEqual(
                json_request(server, 'POST', url, self.command('request_review'), **headers)[0], 202
            )
            self.assertEqual(stopped(self.rt, self.sid)['status'], 'needs_review')

    def test_reassess_keeps_the_original_and_can_retrieve_a_new_release(self):
        self.store.transition(self.key, 'revoke', 'admin', 'test', purpose='model')
        self.assertEqual(self.start()['status'], 'needs_review')
        old = self.rt.records(self.sid, 'messages')
        self.assertEqual(old[-1]['payload']['gaps'], ['knowledge_transmission_denied'])
        key = prepare(self.store, dict(DOCUMENT, version=2, body='红灯新版本'))
        permit(self.store, key)
        self.rt.resume_session(self.sid, self.command('reassess'))
        result = stopped(self.rt, self.sid)
        self.assertEqual(result['status'], 'waiting_human')
        self.assertEqual(result['work_order']['plan']['knowledge_refs'], [key + '#s1'])
        self.assertEqual(self.rt.records(self.sid, 'messages')[: len(old)], old)

    def test_wire_projection_checks_retries_and_summarize(self):
        self.assertEqual(self.start()['status'], 'waiting_human')
        state = self.state()
        snapshot = next(m['payload'] for m in state['messages'] if m['kind'] == 'knowledge_result')
        refs = snapshot['excerpts']
        inputs = dict(
            latest_message=snapshot,
            knowledge=refs,
            history=state['messages'],
            previous_messages=[{'text': 'private-text-from-an-earlier-turn'}],
        )
        opener = Mock(side_effect=TimeoutError())

        def audit(event, data):
            if event == 'failed':
                self.store.transition(self.key, 'revoke', 'admin', 'changed', purpose='model')

        def dispatch(inputs):
            return projection(self.rt, state, inputs)

        schema = object_schema(note=STRING)
        provider = Multimodal('analysis', audit, opener, self.settings, project=dispatch)
        with patch('agent_runtime.provider.time.sleep'), self.assertRaises(KnowledgeDenied):
            provider('system', inputs, schema, {})
        self.assertEqual(opener.call_count, 1)
        body = json.loads(b''.join(opener.call_args.args[0].data))
        sent = body['messages'][1]['content'][0]['text']
        self.assertEqual(sent.count(DOCUMENT['body']), 1)
        self.assertNotIn(DOCUMENT['source'], sent)
        self.assertNotIn('private-text-from-an-earlier-turn', sent)
        self.assertNotIn('sha256', sent)
        self.assertNotIn('revision_digest', sent)
        self.assertEqual(refs[0]['source'], DOCUMENT['source'])
        summary = Multimodal('summarize', Mock(), opener, self.settings, project=dispatch)
        with self.assertRaises(KnowledgeDenied):
            summary('system', dict(knowledge=refs, plan={'findings': [DOCUMENT['body']]}), schema, {})
        self.assertEqual(opener.call_count, 1)
        permit(self.store, self.key)
        different = load(
            self.root,
            {},
            {'model.base_url': 'https://other.invalid', 'privacy.allow_external_evidence_upload': True},
        )
        with patch.object(self.rt, 'settings', different), self.assertRaises(KnowledgeDenied):
            with dispatch(inputs):
                self.fail('General authorization must not release text')
        with self.assertRaises(KnowledgeDenied):
            with dispatch(dict(knowledge=[dict(refs[0], text='forged')])):
                self.fail('Altered record')

    def test_uncited_prose_stays_local_after_revocation(self):
        text = '红灯资料只供初次研判'
        other = prepare(self.store, dict(DOCUMENT, document_id='ENG-OTHER', body=text))
        permit(self.store, other)
        plan = self.start('uncited')['work_order']['plan']
        self.assertEqual(plan['findings'], [text])
        self.assertEqual(plan['knowledge_refs'], [self.key + '#s1'])
        self.store.transition(other, 'revoke', 'admin', 'changed', purpose='model')
        for name in ('approve', 'acknowledge', 'feedback', 'accept'):
            result = action(self.rt, self.sid, name)
        self.assertEqual(result['status'], 'completed')
        self.assertNotIn(text, str(self.summary))
        self.assertEqual(self.summary['knowledge'][0]['text'], DOCUMENT['body'])
        self.assertIn(text, self.rt.records(self.sid, 'report')['report_markdown'])

    def test_pending_model_response_allows_revocation_before_retry(self):
        self.start()
        state = self.state()
        refs = next(m['payload']['excerpts'] for m in state['messages'] if m['kind'] == 'knowledge_result')

        def pending(request, timeout):
            b''.join(request.data)
            # The request has been handed off. Another connection must be able
            # to commit a revocation even if the response never arrives.
            self.store.transition(self.key, 'revoke', 'admin', 'changed', purpose='model')
            raise TimeoutError()

        opener = Mock(side_effect=pending)
        provider = Multimodal('analysis', Mock(), opener, self.settings,
                              project=lambda inputs: projection(self.rt, state, inputs))
        with patch('agent_runtime.provider.time.sleep'), self.assertRaises(KnowledgeDenied):
            provider('system', dict(knowledge=refs), object_schema(note=STRING), {})
        opener.assert_called_once()

    def test_engineering_fixture_requires_demo_profile_and_model_permission(self):
        self.evidence, record, _ = incident(self.root)
        self.event = record['event_id']
        self.store.transition(self.key, 'withdraw', 'admin', 'demo only')
        key = prepare(self.store, dict(DOCUMENT, document_id='ENG-FIXTURE', fixture=True))
        permit(self.store, key)
        self.assertEqual(self.start()['status'], 'waiting_human')
        state = self.state()
        refs = next(m['payload']['excerpts'] for m in state['messages'] if m['kind'] == 'knowledge_result')
        self.assertEqual(refs[0]['id'], key + '#s1')
        with patch.object(self.store, 'allow_fixtures', False), self.assertRaises(KnowledgeDenied):
            with projection(self.rt, state, dict(knowledge=refs)):
                self.fail('Production profile')
        self.store.transition(key, 'revoke', 'admin', 'changed', purpose='model')
        with self.assertRaises(KnowledgeDenied):
            with projection(self.rt, state, dict(knowledge=refs)):
                self.fail('No grant')

    def test_registered_demo_and_model_ids_never_grant_field_applicability(self):
        state = initial_state('example', self.evidence.incident_record(self.event), limits(self.settings))
        service = SimpleNamespace(evidence=self.evidence)
        context = scope(service, state)
        self.assertEqual(context['asset_ids'], ['P04-CAB'])
        self.assertEqual(context['locations'], ['P04-CAB'])
        self.assertEqual(context['categories'], ['other'])
        key = prepare(
            self.store,
            dict(DOCUMENT, document_id='ENG-ID', body='遥测手册', scope={'asset_ids': ['P04-VENT']}),
        )
        result = self.store.retrieve('P04-VENT 遥测手册', context=context)
        self.assertEqual(result['outcome'], 'wrong_equipment')
        evidence, row, _ = incident(self.root / 'demo-point', point='P04-VENT', field=True)
        service.evidence = evidence
        state = initial_state('sample', evidence.incident_record(row['event_id']), limits(self.settings))
        self.assertEqual(scope(service, state)['asset_ids'], [])
        self.assertFalse(any(h['id'].startswith(key) for h in result['excerpts']))
