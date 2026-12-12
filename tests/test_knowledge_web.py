import tempfile
import unittest
from pathlib import Path

from http_support import json_request, running
from test_roadwatch_rag import FixtureEmbedder

from roadwatch_config import load
from roadwatch_rag import RagStore
from robot_gateway import RobotConfig
from server import RoadWatchServer

TOKEN = 'temporary-operator-token'
AUTH = {'Authorization': 'Bearer ' + TOKEN}


def operator(server, method, path, payload=None, **headers):
    return json_request(server, method, path, payload, **AUTH, **headers)


class KnowledgeWebTests(unittest.TestCase):
    def test_search_and_review_use_the_live_store(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            model = FixtureEmbedder()
            store = RagStore(root / 'knowledge.sqlite3', model)
            store.seed()
            lesson = store.submit_lesson(
                {
                    'title': '复测照片角度',
                    'body': '固定复测照片角度，记录拍摄点位。',
                    'incident_id': 'INC-1',
                    'work_order_id': 'WO-1',
                    'fixture': True,
                    'evidence_refs': ['EV-1'],
                    'status': 'pending_review',
                }
            )
            with running(
                RoadWatchServer(
                    ('127.0.0.1', 0),
                    RobotConfig(),
                    root / 'evidence',
                    store,
                    settings=load(root, {}, {'security.operator_token': TOKEN}),
                )
            ) as server:
                search = '/api/knowledge/search'
                review = f'/api/knowledge/lessons/{lesson}/review'
                self.assertEqual(json_request(server, 'POST', search, {'query': '配电柜'})[0], 403)
                self.assertEqual(json_request(server, 'GET', '/api/knowledge/lessons')[0], 403)
                model.failure = True
                code, response = operator(server, 'POST', search, {'query': '配电柜'})
                self.assertEqual(code, 200)
                doc = next(hit for hit in response['results'] if hit['document_id'] == 'KB-006')
                self.assertEqual(doc['id'], 'KB-006@1#s1')
                self.assertTrue(doc['fixture'])
                self.assertIn('设备档案', doc['title'])
                self.assertIn('示范场景', doc['source'])
                self.assertEqual(operator(server, 'POST', search, {'query': '复测照片'})[1]['results'], [])
                code, response = operator(server, 'GET', '/api/knowledge/lessons')
                self.assertEqual(code, 200)
                self.assertEqual(response['lessons'][0]['evidence_refs'], ['EV-1'])
                decision = {'action': 'approve', 'reviewer': '值班员'}
                self.assertEqual(
                    operator(server, 'POST', review, decision, Origin='https://unrelated.example')[0], 403
                )
                self.assertEqual(store.get_document(lesson, 1)['status'], 'pending_review')
                self.assertEqual(operator(server, 'POST', review, decision)[1]['status'], 'approved')
                self.assertEqual(operator(server, 'POST', review, {**decision, 'action': 'reject'})[0], 409)
                self.assertEqual(
                    operator(server, 'GET', '/api/knowledge/lessons'),
                    (200, {'lessons': [], 'next_cursor': None, 'review_authorization': 'operator'}),
                )
                code, response = operator(server, 'POST', search, {'query': '复测照片'})
                self.assertEqual(code, 200)
                self.assertEqual(response['results'][0]['document_id'], lesson)

    def test_unconfigured_knowledge_does_not_break_page_or_other_routes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with running(
                RoadWatchServer(
                    ('127.0.0.1', 0),
                    RobotConfig(),
                    root / 'evidence',
                    settings=load(root, {}, {'security.operator_token': TOKEN}),
                )
            ) as server:
                code, data = operator(server, 'POST', '/api/knowledge/search', {'query': '排水'})
                self.assertEqual((code, data['code']), (503, 'index_not_ready'))
                self.assertEqual(operator(server, 'POST', '/api/knowledge/search', {'query': ' '})[0], 400)
                self.assertEqual(operator(server, 'GET', '/api/events')[0], 200)
                code, data = operator(server, 'GET', '/')
                self.assertEqual(code, 200)
                self.assertIn(b'id="rag-workspace"', data)
                self.assertIn(b'assets/knowledge-rag.js', data)
                self.assertEqual(operator(server, 'GET', '/assets/knowledge-rag.js')[0], 200)

    def test_document_seat_history_pagination_and_conflicts(self):
        from roadwatch_evaluation.knowledge_workflow import DOCUMENT

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        store = RagStore(root / 'docs.db')
        for version in (1, 2):
            store.import_reviewed(
                dict(DOCUMENT, version=version, body='\n\n'.join(['图像原文'] * 12)), 'import'
            )
            store.transition(f'ENG-WORK@{version}', 'submit', 'admin', 'test')
        settings = load(
            root,
            {},
            {
                'security.mode': 'session',
                'security.session_secret': 's' * 32,
                'security.login_password': 'p' * 20,
                'security.secure_cookie': False,
            },
        )
        server = self.enterContext(
            running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), root / 'evidence', store, settings))
        )
        endpoint = '/api/knowledge/documents'
        detail = endpoint + '/ENG-WORK@1'
        headers = {
            'Cookie': 'rw_session=' + server.sessions.issue(),
            'Origin': 'http://127.0.0.1:' + str(server.server_port),
        }
        for path in (endpoint, detail, '/api/knowledge/lessons'):
            self.assertEqual(json_request(server, 'GET', path)[0], 403)
        self.assertEqual(json_request(server, 'POST', '/api/knowledge/search', {'query': '图像'})[0], 403)
        code, listing = json_request(server, 'GET', endpoint, **headers)
        self.assertEqual(code, 200)
        self.assertEqual(len(listing['documents']), 2)
        self.assertNotIn('图像原文', str(listing))
        code, data = json_request(server, 'GET', detail, **headers)
        self.assertEqual(len(data['chunks']), 10)
        self.assertEqual(data['next_offset'], 10)
        self.assertEqual(len(json_request(server, 'GET', detail + '?offset=10', **headers)[1]['chunks']), 2)
        decision = dict(action='approve', digest=data['digest'], reason='checked')
        for extra in (dict(actor='forged'), dict(action='release')):
            self.assertEqual(
                json_request(server, 'POST', detail + '/review', decision | extra, **headers)[0], 400
            )
        self.assertEqual(
            json_request(
                server,
                'POST',
                detail + '/review',
                decision,
                **(headers | {'Origin': 'https://other.invalid'}),
            )[0],
            403,
        )
        for body, expected in ((decision | dict(digest='stale'), 409), (decision, 200), (decision, 409)):
            self.assertEqual(json_request(server, 'POST', detail + '/review', body, **headers)[0], expected)
        self.assertEqual(store.inspect('ENG-WORK@1')['history'][0]['actor'], '部署授权操作席')
        for action in ('verify', 'release'):
            store.transition('ENG-WORK@1', action, 'local', action)
        results = json_request(server, 'POST', '/api/knowledge/search', {'query': '图像'}, **headers)[1]
        self.assertEqual(len(results['results']), 3)
        self.assertEqual(results['results'][0]['text'], '图像原文')
        body = dict(digest=data['digest'], reason='conflicting', other='ENG-WORK@2')
        self.assertEqual(json_request(server, 'POST', detail + '/conflict', body, **headers)[0], 200)
        self.assertEqual(json_request(server, 'POST', detail + '/conflict', body, **headers)[0], 409)
        self.assertTrue(store.inspect('ENG-WORK@2')['conflict'])
        for path in ('/data/rag/docs.db', '/docs.db.originals/' + data['source_sha256']):
            self.assertEqual(json_request(server, 'GET', path, **headers)[0], 404)
