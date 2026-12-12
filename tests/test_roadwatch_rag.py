import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from incident_agents.analysis import knowledge_records
from incident_agents.contracts import Message
from roadwatch_rag import (
    ApiEmbedder, EmbeddingError, IndexNotReady, RagStore, ReviewConflict, answer_request,
)
from roadwatch_rag.bundled import BUNDLED_ENTRIES


class FixtureEmbedder:
    """Predictable vectors for testing ranking and lifecycle without a provider account."""

    def __init__(self, profile='fixtures', dimensions=5):
        self.profile = profile
        self.dimensions = dimensions
        self.failure = False

    def embed(self, texts):
        if self.failure:
            raise EmbeddingError('Fixture provider unavailable')

        def vector(text):
            terms = (
                ('配电', '指示灯', '红灯', '机电', '告警'),
                ('排水', '水痕', '积水', '墙面发潮'),
                ('衬砌', '裂缝', '裂纹', '线状'),
                ('复测照片角度',),
                ('海上风浪',),
            )
            return [float(any(word in text for word in matches)) for matches in terms][
                :self.dimensions
            ] if any(word in text for matches in terms for word in matches) else [
                0.5, 0.5, 0.5, 0.0, -1.0,
            ][:self.dimensions]

        return [vector(text) for text in texts]


class RagStoreTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'knowledge.sqlite3'
        self.model = FixtureEmbedder()
        self.store = RagStore(self.path, self.model)

    def seed(self):
        self.store.seed()
        self.store.build_index()

    def lesson(self, **edits):
        return {
            'title': '复测照片角度', 'body': '固定复测照片角度，记录拍摄点位。',
            'incident_id': 'INC-1', 'work_order_id': 'WO-1', 'fixture': True,
            'evidence_refs': ['EV-1', 'EV-2'], 'status': 'pending_review', **edits,
        }

    def test_demo_search_and_citation_message(self):
        self.assertEqual(self.store.seed(), 12)
        self.assertEqual(self.store.seed(), 0)
        self.assertTrue(self.store.search('配电柜亮红灯', include_fixture=True))
        with self.assertRaises(IndexNotReady):
            self.store.search_vector('配电柜亮红灯')
        self.assertEqual(self.store.build_index(), 12)
        for query, expected in (
            ('配电柜红灯亮了，下一步应该核对什么？', 'KB-006'),
            ('排水沟附近墙面发潮，应该从哪里调查？', 'KB-005'),
            ('衬砌发现细裂纹，需要怎样补拍？', 'KB-001'),
        ):
            with self.subTest(query=query):
                results = self.store.search_vector(query)
                self.assertLessEqual(len(results), 3)
                self.assertIn(expected, [row['document_id'] for row in results])
                self.assertTrue(all(row['fixture'] and row['version'] == '1' for row in results))
        request = Message('INC-2', 'query-1', 'analysis', 'rag', 'knowledge_request',
                          '检索设备档案', {'query': '配电柜亮红灯'})
        self.assertEqual(answer_request(self.store, request).payload['outcome'], 'no_corpus')
        response = answer_request(self.store, request, include_fixture=True)
        self.assertEqual(response.reply_to, request.id)
        self.assertEqual(response.sender, 'rag')
        self.assertIn('KB-006@1#s1', knowledge_records((request, response)))
        self.assertEqual(self.store.search_vector('海上风浪'), [])
        self.assertEqual(answer_request(self.store, Message(
            'INC-2', 'query-2', 'analysis', 'rag', 'knowledge_request',
            '检索', {'query': '海上风浪'},
        ), include_fixture=True).payload['outcome'], 'no_match')

    def test_pending_approval_retry_reopen_and_self_exclusion(self):
        self.seed()
        candidate = self.lesson()
        lesson = self.store.submit_lesson(candidate)
        self.assertEqual(self.store.submit_lesson(self.lesson(evidence_refs=['EV-2', 'EV-1'])), lesson)
        with self.assertRaises(ReviewConflict):
            self.store.submit_lesson(self.lesson(title='另一个经验'))
        self.assertEqual(self.store.search('复测照片', include_fixture=True), [])
        self.model.failure = True
        self.assertEqual(self.store.get_document(lesson, 1)['status'], 'pending_review')
        self.assertFalse(self.store.search('复测照片', include_fixture=True))
        self.assertEqual(self.store.review_lesson(lesson, approve=True, reviewer='值班席'), 'approved')
        self.assertEqual(self.store.review_lesson(lesson, approve=True, reviewer='值班席'), 'approved')
        reopened = RagStore(self.path, FixtureEmbedder())
        self.assertEqual(reopened.get_document(lesson, 1)['evidence_refs'], ['EV-1', 'EV-2'])
        self.assertEqual(reopened.get_document(lesson, 1)['reviewed_by'], '值班席')
        self.assertEqual(reopened.search('复测照片', include_fixture=True, exclude_incident_id='INC-1'), [])
        self.assertEqual(reopened.search('复测照片', include_fixture=True, exclude_incident_id='INC-2')[0]['document_id'],
                         lesson)

    def test_rejected_lesson_requires_no_provider_and_cannot_publish(self):
        self.seed()
        lesson = self.store.submit_lesson(self.lesson())
        self.model.failure = True
        self.assertEqual(self.store.review_lesson(lesson, approve=False, reviewer='值班席'), 'rejected')
        with self.assertRaises(ReviewConflict):
            self.store.review_lesson(lesson, approve=True, reviewer='值班席')
        self.model.failure = False
        self.assertEqual(self.store.search('复测照片', include_fixture=True), [])

    def test_switching_model_keeps_indexes_separate(self):
        self.seed()
        other = RagStore(self.path, FixtureEmbedder('other model', dimensions=4))
        with self.assertRaises(IndexNotReady):
            other.search_vector('配电柜')
        other.build_index()
        self.assertTrue(self.store.search_vector('配电柜'))
        self.assertTrue(other.search_vector('配电柜'))

        lesson = self.store.submit_lesson(self.lesson())
        self.store.review_lesson(lesson, approve=True, reviewer='值班席')
        for store in (self.store, other):
            self.assertEqual(store.search('复测照片', include_fixture=True)[0]['role'], 'precedent')
            self.assertFalse(store.search_vector('复测照片角度'))

    def test_provider_failure_and_dimensions_changed_are_distinct(self):
        self.seed()
        self.model.failure = True
        with self.assertRaises(EmbeddingError):
            self.store.build_index()
        with self.assertRaises(EmbeddingError):
            self.store.search_vector('配电柜')
        self.model.failure = False
        self.assertTrue(self.store.search_vector('配电柜'))
        self.model.dimensions = 4
        with self.assertRaises(IndexNotReady):
            self.store.search_vector('配电柜')
        self.store.build_index()
        self.assertTrue(self.store.search_vector('配电柜'))

    def test_latest_version_in_search_previous_version_still_resolves(self):
        self.seed()
        entry = BUNDLED_ENTRIES[0]
        changed = (*entry[:3], entry[3] + '记录采集距离。', entry[4])
        with patch('roadwatch_rag.store.BUNDLED_ENTRIES', (changed,)):
            with self.assertRaisesRegex(RuntimeError, 'version bump'):
                self.store.seed()
            with patch('roadwatch_rag.store.BUNDLED_VERSION', 2):
                self.store.seed()
        self.store.build_index()
        results = self.store.search_vector('衬砌裂纹')
        self.assertIn('KB-001@2#1', [row['id'] for row in results])
        self.assertNotIn('KB-001@1#1', [row['id'] for row in results])
        self.assertEqual(self.store.get_document('KB-001', 1)['body'], entry[3])

    def test_demo_index_unaffected_by_approval_but_rejects_changed_bundle(self):
        self.seed()
        lesson = self.store.submit_lesson(self.lesson())
        embed = self.model.embed

        def embed_while_reviewing(texts):
            self.store.review_lesson(lesson, approve=True, reviewer='值班席')
            return embed(texts)

        builder = RagStore(self.path, FixtureEmbedder())
        with patch.object(builder.embedder, 'embed', side_effect=embed_while_reviewing):
            self.assertEqual(builder.build_index(), 12)

        def change_bundle(texts):
            with patch('roadwatch_rag.store.BUNDLED_VERSION', 2):
                self.store.seed()
            return embed(texts)

        with patch.object(builder.embedder, 'embed', side_effect=change_bundle):
            with self.assertRaises(IndexNotReady):
                builder.build_index()
        self.assertEqual(self.store.search('复测照片', include_fixture=True)[0]['document_id'], lesson)


class ApiEmbedderTests(unittest.TestCase):
    def test_openai_compatible_request_and_index_order(self):
        adapter = ApiEmbedder('http://127.0.0.1:11434/v1/', 'local-model', transmission_allowed=True)
        with patch('roadwatch_rag.embeddings.build_opener') as opener:
            reader = opener.return_value.open.return_value.__enter__.return_value
            reader.read.return_value = json.dumps({'data': [
                {'index': 1, 'embedding': [0, 1]},
                {'index': 0, 'embedding': [1, 0]},
            ]})
            self.assertEqual(adapter.embed(['柜组', '水痕']), [[1, 0], [0, 1]])
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, 'http://127.0.0.1:11434/v1/embeddings')
            self.assertIsNone(request.get_header('Authorization'))
            self.assertEqual(json.loads(request.data), {'model': 'local-model', 'input': ['柜组', '水痕'], 'encoding_format': 'float'})
            reader.read.return_value = '{"data": [{"index": 0}, {"index": 0}]}'
            with self.assertRaises(EmbeddingError):
                adapter.embed(['柜组', '水痕'])

    def test_environment_keeps_openai_key_out_of_local_requests(self):
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'cloud-key'}, clear=True):
            hosted = ApiEmbedder.from_env()
            self.assertEqual(hosted.model, 'text-embedding-3-small')
            self.assertEqual(hosted.api_key, 'cloud-key')
            with patch.dict(os.environ, {'RAG_EMBEDDING_BASE_URL': 'http://localhost:11434/v1',
                                         'RAG_EMBEDDING_MODEL': 'local-model'}):
                self.assertEqual(ApiEmbedder.from_env().api_key, '')
