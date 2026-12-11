import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from uuid import uuid4

from robot_gateway import RobotConfig
from server import RoadWatchServer
from test_robot_gateway import running
from test_swarm_runtime import META, capture, runtime, wait


class SwarmApi(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.rt = runtime(temp.name)
        self.rt.rag().seed()
        self.rt.rag().build_index()
        self.event, _ = self.rt.evidence.report(capture(self.rt.evidence), META)
        server = RoadWatchServer(('127.0.0.1', 0), RobotConfig(), Path(temp.name) / 'evidence')
        server.swarm_token = uuid4().hex
        server.swarm = self.rt
        self.port = server.server_port
        self.headers = {'Authorization': 'Bearer ' + server.swarm_token, 'Content-Type': 'application/json'}
        self.enterContext(running(server))

    def request(self, path='', body=None, headers=None):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=3)
        try:
            conn.request(
                'GET' if body is None else 'POST',
                '/api/swarm/sessions' + path,
                None if body is None else json.dumps(body),
                self.headers if headers is None else headers,
            )
            res = conn.getresponse()
            return res.status, json.loads(res.read())
        finally:
            conn.close()

    def subscribe(self, sid, cursor):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=4)
        conn.request(
            'GET',
            '/api/swarm/sessions/' + sid + '/stream',
            headers={**self.headers, 'Last-Event-ID': str(cursor)},
        )
        res = conn.getresponse()
        self.assertEqual(res.getheader('Content-Type').split(';')[0], 'text/event-stream')
        self.addCleanup(conn.close)
        self.addCleanup(res.close)
        return res

    def read(self, stream):
        while line := stream.readline():
            if line.startswith(b'data: '):
                return json.loads(line[6:])
        self.fail('unexpected SSE EOF')

    def test_auth_history_concurrent_actions_and_reconnect(self):
        self.assertEqual(self.request(headers={})[0], 403)
        self.assertEqual(self.request(body={'incident_id': self.event['id'], 'prompt': 'test'})[0], 400)
        status, data = self.request(body={'incident_id': self.event['id']})
        self.assertEqual(status, 201)
        sid = data['session_id']
        pending = wait(self.rt, sid, 'waiting_human')['pending_action']
        stream1, stream2 = self.subscribe(sid, 0), self.subscribe(sid, 0)
        first = self.read(stream1)
        self.assertEqual(first, self.read(stream2))
        stream1.close()
        self.assertEqual(self.read(self.subscribe(sid, first['sequence']))['sequence'], 2)
        fields = {k: pending[k] for k in ('interrupt_id', 'expected_version', 'work_order_id')}
        body = dict(fields, action_id='approval', action='approve', note='已核对')
        self.assertEqual(self.request('/' + sid + '/actions', dict(body, actor='fake'))[0], 400)
        self.assertEqual(self.request('/' + sid + '/actions', dict(body, action='feedback'))[0], 400)
        self.assertEqual(self.request('/' + sid + '/actions', body, {})[0], 403)
        with ThreadPoolExecutor(2) as pool:
            statuses = list(
                pool.map(
                    lambda i: self.request('/' + sid + '/actions', dict(body, action_id=str(i)))[0],
                    range(2),
                )
            )
        self.assertEqual(sorted(statuses), [202, 409])
        self.assertEqual(wait(self.rt, sid, 'waiting_human')['work_order']['status'], 'approved')
        while (event := self.read(stream2))['type'] != 'workorder.updated':
            self.assertGreater(event['sequence'], first['sequence'])
        self.assertEqual(event['payload']['status'], 'approved')
        self.assertEqual(self.request('/' + sid + '/report')[0], 404)

    def test_reject_and_record_review(self):
        sid = self.rt.create_session(self.event['id'])
        pending = wait(self.rt, sid, 'waiting_human')['pending_action']
        self.rt.resume_session(
            sid,
            dict(
                action_id='reject',
                action='reject',
                note='不采纳',
                **{k: pending[k] for k in ('work_order_id', 'expected_version', 'interrupt_id')},
            ),
        )
        state = wait(self.rt, sid, 'needs_review')
        self.assertEqual(state['work_order']['status'], 'rejected')
        self.rt.resume_session(
            sid,
            dict(
                action_id='record',
                action='record_review',
                note='已转班组现场核查',
                interrupt_id=state['pending_action']['interrupt_id'],
            ),
        )
        wait(self.rt, sid, 'completed')
        self.assertEqual(self.rt.records(sid, 'messages')[-1]['kind'], 'review_record')
        self.assertEqual(self.request('/' + sid + '/report')[0], 404)

    def test_live_knowledge_review_uses_server_identity(self):
        from test_knowledge_web import KnowledgeWebTests
        from unittest.mock import patch

        # Use the same RAG service the graph used when submitting the candidate.
        rag = self.rt.rag()
        candidate = dict(
            title='测试经验',
            body='配电复查',
            fixture=True,
            incident_id=self.event['id'],
            work_order_id='WO-TEST',
            evidence_refs=['test'],
            status='pending_review',
        )
        lesson = rag.submit_lesson(candidate)
        path = '/api/knowledge/lessons/' + lesson + '/review'
        api = type('Address', (), {'server_port': self.port})
        with patch('server.RoadWatchServer.knowledge_store', return_value=rag):
            send = KnowledgeWebTests.request
            self.assertEqual(send(api, 'POST', path, {'action': 'approve', 'reviewer': '客户端'})[0], 403)
            self.assertEqual(send(api, 'POST', path, {'action': 'approve'}, **self.headers)[0], 200)
            self.assertEqual(rag.get_document(lesson, 1)['reviewed_by'], '部署授权操作席')
