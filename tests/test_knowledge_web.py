import json
import os
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

from roadwatch_rag import RagStore
from robot_gateway import RobotConfig
from server import RoadWatchServer
from test_roadwatch_rag import FixtureEmbedder
from test_robot_gateway import running


class KnowledgeWebTests(unittest.TestCase):
    @staticmethod
    def request(server, method, path, payload=None, **extra_headers):
        with_connection = HTTPConnection('127.0.0.1', server.server_port, timeout=5)
        try:
            headers = extra_headers.copy()
            body = None
            if payload is not None:
                headers['Content-Type'] = 'application/json'
                body = json.dumps(payload).encode()
            with_connection.request(method, path, body, headers)
            response = with_connection.getresponse()
            data = response.read()
            if response.headers.get_content_type() == 'application/json':
                data = json.loads(data)
            return response.status, data
        finally:
            with_connection.close()

    def test_search_and_review_use_the_live_store(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            model = FixtureEmbedder()
            store = RagStore(root / 'knowledge.sqlite3', model)
            store.seed()
            lesson = store.submit_lesson({
                'title': '复测照片角度', 'body': '固定复测照片角度，记录拍摄点位。',
                'incident_id': 'INC-1', 'work_order_id': 'WO-1', 'fixture': True,
                'evidence_refs': ['EV-1'], 'status': 'pending_review',
            })
            with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(),
                                         root / 'evidence', store)) as server:
                search = '/api/knowledge/search'
                review = f'/api/knowledge/lessons/{lesson}/review'
                self.assertEqual(self.request(server, 'POST', search, {'query': '配电柜'})[0], 503)
                store.build_index()
                code, response = self.request(server, 'POST', search, {'query': '配电柜'})
                self.assertEqual(code, 200)
                doc = next(hit for hit in response['results'] if hit['document_id'] == 'KB-006')
                self.assertEqual(doc['id'], 'KB-006@1#1')
                self.assertTrue(doc['fixture'])
                self.assertIn('设备档案', doc['title'])
                self.assertIn('示范场景', doc['source'])
                self.assertEqual(self.request(server, 'POST', search, {'query': '复测照片角度'}),
                                 (200, {'results': []}))
                code, response = self.request(server, 'GET', '/api/knowledge/lessons')
                self.assertEqual(code, 200)
                self.assertEqual(response['lessons'][0]['evidence_refs'], ['EV-1'])
                decision = {'action': 'approve', 'reviewer': '值班员'}
                self.assertEqual(self.request(server, 'POST', review, decision,
                                              Origin='https://unrelated.example')[0], 403)
                model.failure = True
                self.assertEqual(self.request(server, 'POST', review, decision)[0], 502)
                self.assertEqual(store.get_document(lesson, 1)['status'], 'pending_review')
                model.failure = False
                self.assertEqual(self.request(server, 'POST', review, decision)[1]['status'], 'approved')
                self.assertEqual(self.request(server, 'POST', review, {**decision, 'action': 'reject'})[0], 409)
                self.assertEqual(self.request(server, 'GET', '/api/knowledge/lessons'),
                                 (200, {'lessons': [], 'next_cursor': None}))
                code, response = self.request(server, 'POST', search, {'query': '复测照片角度'})
                self.assertEqual(code, 200)
                self.assertEqual(response['results'][0]['document_id'], lesson)

    def test_unconfigured_knowledge_does_not_break_page_or_other_routes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with patch.dict(os.environ, {'RAG_DB_PATH': str(root / 'missing.sqlite3')}):
                with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), root / 'evidence')) as server:
                    code, data = self.request(server, 'POST', '/api/knowledge/search', {'query': '排水'})
                    self.assertEqual((code, data['code']), (503, 'index_not_ready'))
                    self.assertEqual(self.request(server, 'POST', '/api/knowledge/search', {'query': ' '})[0], 400)
                    self.assertEqual(self.request(server, 'GET', '/api/events')[0], 200)
                    code, data = self.request(server, 'GET', '/')
                    self.assertEqual(code, 200)
                    self.assertIn(b'id="rag-workspace"', data)
                    self.assertIn(b'assets/knowledge-rag.js', data)
                    self.assertEqual(self.request(server, 'GET', '/assets/knowledge-rag.js')[0], 200)
