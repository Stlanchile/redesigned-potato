import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from incident_agents.analysis import knowledge_records
from incident_agents.contracts import ContractError, Message
from roadwatch_config import live_problem, load
from roadwatch_evaluation.common import dataset
from roadwatch_evaluation.knowledge import (
    ENDPOINT,
    Benchmark,
    SyntheticVectors,
    metrics,
    permit,
    prepare,
)
from roadwatch_evaluation.knowledge_workflow import DOCUMENT
from roadwatch_rag import (
    EmbeddingError,
    IndexNotReady,
    RagError,
    RagStore,
    ReviewConflict,
    answer_request,
)
from roadwatch_rag.extraction import digest
from roadwatch_rag.governance import inventory
from roadwatch_rag.retrieval import readiness
from roadwatch_rag.store import SCHEMA


def pdf(path, pages):
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(width=360, height=360)
        if not text:
            continue
        font = DictionaryObject(
            {
                NameObject('/' + k): NameObject('/' + v)
                for k, v in dict(Type='Font', Subtype='Type1', BaseFont='Helvetica').items()
            }
        )
        page[NameObject('/Resources')] = DictionaryObject(
            {NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})}
        )
        content = DecodedStreamObject()
        content.set_data(f'BT /F1 12 Tf 10 24 Td ({text}) Tj ET'.encode())
        page[NameObject('/Contents')] = content
    writer.write(path)


class Governance(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / 'knowledge.db'
        self.store = RagStore(
            self.path, SyntheticVectors(), trusted={'model': ENDPOINT, 'embedding': ENDPOINT}
        )
        self.meta = {k: v for k, v in DOCUMENT.items() if k != 'body'} | {'scope': {'all': True}}

    def release(self, key, stop=None):
        for action in ('submit', 'approve', 'verify', 'release'):
            if action == stop:
                return
            self.store.transition(key, action, 'operator' if action == 'approve' else 'admin', action)

    def test_reviewed_inspection_scope_is_exact_and_immutable(self):
        file = self.root / 'meter.md'
        file.write_text('仪表读数核对')
        for category in ('environment_anomaly', 'equipment_overtemperature', 'electrical_anomaly',
                         'meter_reading_anomaly', 'indicator_anomaly'):
            with self.subTest(category=category):
                scope = {'categories': [category]}
                key = self.store.intake(file, dict(self.meta, document_id='ENG-' + category.upper().replace('_', '-'),
                                                   scope=scope, retain=True), 'importer')
                self.release(key)
                before = self.store.inspect(key)
                hits = self.store.search('仪表读数核对', context=scope)
                self.assertEqual([hit['scope'] for hit in hits], [scope])
                self.assertFalse(self.store.search('仪表读数核对', context={'categories': ['lighting']}))
                self.assertEqual(self.store.inspect(key), before)

    def test_import_offsets_permissions_original_integrity_and_immutable_chunks(self):
        file = self.root / 'private.md'
        body = '# 设备\n\n## 复核\n红灯' + '影像' * 900 + '\n\n## 接线\n1.1 实物编号\n1.2 记录\n'
        file.write_bytes(body.encode())
        meta = dict(self.meta, retain=True)
        key = self.store.intake(file, meta, 'importer')
        self.assertEqual(key, self.store.intake(file, meta, 'other'))
        info = self.store.inspect(key)
        self.assertEqual(len(info['history']), 1)
        self.assertEqual(info['status'], 'draft')
        self.assertIsNone(info['edition'])
        self.assertNotIn(str(self.root), str(info))
        self.assertFalse(self.store.search('红灯'))
        self.assertTrue(any(c['section'] == '设备 / 复核' for c in info['chunks']))
        self.assertTrue(any(c['section'] == '设备 / 接线 / 1.2 记录' for c in info['chunks']))
        for chunk in info['chunks']:
            self.assertLessEqual(len(chunk['text']), 800)
            self.assertEqual(body[chunk['start_offset'] : chunk['end_offset']], chunk['text'])
            self.assertEqual(digest(chunk['text']), chunk['sha256'])
        original = self.store.originals / info['source_sha256']
        self.assertEqual(original.read_bytes(), body.encode())
        self.assertEqual(original.stat().st_mode & 0o077, 0)
        file.write_text(body + '!')
        with self.assertRaises(ReviewConflict):
            self.store.intake(file, meta, 'importer')
        self.release(key)
        result = self.store.search('红灯')[0]
        self.assertEqual(self.store.resolve(result['id']), result)
        for sql in [
            "UPDATE chunks SET text='other'",
            'DELETE FROM chunks',
            "UPDATE revisions SET attestation='{}'",
            "UPDATE documents SET body='other'",
        ]:
            with self.assertRaises(sqlite3.IntegrityError), self.store._db(write=True) as db:
                db.execute(sql)
        original.write_bytes(b'changed')
        self.assertEqual(self.store.retrieve('红灯')['outcome'], 'integrity_failure')
        self.assertEqual(readiness(self.path)['integrity_failures'], 1)
        with self.assertRaises(RagError):
            self.store.resolve(result['id'])

    def test_pdf_pages_mixed_scans_and_malformed_sources(self):
        file = self.root / 'manual.pdf'
        pdf(file, ['First page', 'Next page'])
        key = self.store.intake(file, self.meta, 'operator')
        self.assertFalse(self.store.originals.exists())
        pages = self.store.inspect(key)['chunks']
        self.assertEqual([(c['page'], c['text']) for c in pages], [(1, 'First page'), (2, 'Next page')])
        self.assertGreater(pages[1]['start_offset'], pages[0]['end_offset'])
        pdf(file, ['Partial', None])
        partial = self.store.intake(file, dict(self.meta, version=2), 'operator')
        self.assertEqual(self.store.inspect(partial)['extraction']['incomplete_pages'], [2])
        with self.assertRaises(ReviewConflict):
            self.store.transition(partial, 'submit', 'operator', 'unsafe')
        for ext, raw in [
            ('pdf', b'broken'),
            ('md', b'\xff'),
            ('txt', b'  '),
            ('json', b'{"body":"a","body":"b"}'),
            ('html', b'<a>'),
        ]:
            file = self.root / f'bad.{ext}'
            file.write_bytes(raw)
            with self.assertRaises(ValueError):
                self.store.intake(file, self.meta, 'operator')

    def test_cli_json_text_and_migration_dry_run(self):
        db = self.root / 'cli.db'

        def command(*args):
            result = subprocess.check_output(
                [sys.executable, '-m', 'roadwatch_rag', *args],
                env={**os.environ, 'ROADWATCH_RAG_DB_PATH': str(db)},
            )
            return json.loads(result)

        self.assertEqual(command('migrate', '--dry-run')['version'], 0)
        self.assertFalse(db.exists())
        self.assertEqual(command('migrate')['version'], 2)
        meta = self.root / 'meta.json'
        meta.write_text(json.dumps(self.meta))
        file = self.root / 'manual.txt'
        file.write_text('设备复核')
        key = command('import', file, '--metadata', meta, '--actor', 'importer')['revision']
        command('submit', key, '--actor', 'importer', '--reason', 'ready')
        self.assertEqual(command('inspect', key)['status'], 'pending_review')
        cli_store = RagStore(db)
        cli_store.transition(key, 'approve', 'seat', 'checked')
        for step in ('verify', 'release'):
            command(step, key, '--actor', 'admin', '--reason', 'checked')
        hit = command('search', '设备复核')['excerpts'][0]
        self.assertEqual(command('resolve-citation', hit['id']), hit)
        self.assertEqual(command('index')['indexed'], 1)
        command('withdraw', key, '--actor', 'admin', '--reason', 'changed')
        self.assertEqual(command('search', '设备复核')['excerpts'], [])
        meta.write_text(json.dumps(dict(DOCUMENT, version=2)))
        self.assertEqual(command('import', meta, '--actor', 'operator')['revision'], 'ENG-WORK@2')

    def test_authorization_checks_only_the_cited_revisions(self):
        key = prepare(self.store, DOCUMENT)
        permit(self.store, key)
        prepare(self.store, dict(DOCUMENT, document_id='ENG-OTHER'))
        cited = self.store.resolve(key + '#s1')
        with self.store._db() as db, patch.object(self.store, 'intact', wraps=self.store.intact) as intact:
            self.assertTrue(self.store.valid(db, [cited], DOCUMENT['scope'],
                                             endpoint=ENDPOINT, require_permission=True))
            self.assertEqual([call.args[1]['revision'] for call in intact.call_args_list], [key])
            self.assertFalse(self.store.valid(db, [cited], {'locations': ['P03']}))

    def test_inactive_replacement_preserves_the_current_release(self):
        key = prepare(self.store, self.meta | dict(body='红灯复核'))
        for version, dates in enumerate([dict(effective_from='2099-01-01'),
                                         dict(effective_until='2000-01-01')], 2):
            new = prepare(self.store, dict(self.meta, body='红灯修订', version=version,
                                           lifecycle='verified', **dates))
            with self.assertRaises(ReviewConflict):
                self.store.transition(new, 'release', 'admin', 'replace', other=key)
            self.assertEqual(self.store.inspect(new)['status'], 'verified')
            self.assertEqual(self.store.search('红灯')[0]['id'], key + '#s1')

    def test_concurrent_reviews_supersession_and_conflict_resolution(self):
        key = prepare(self.store, self.meta | dict(body='红灯复核'))
        old = self.store.search('红灯')[0]
        second = '%s@%s' % self.store.import_reviewed(dict(self.meta, version=2, body='红灯修订'), 'ops')
        self.release(second, 'approve')

        def compete(_):
            try:
                self.store.transition(second, 'approve', 'seat', 'checked')
                return True
            except ReviewConflict:
                return False

        with ThreadPoolExecutor(2) as executor:
            self.assertEqual(sum(executor.map(compete, range(2))), 1)
        self.store.transition(second, 'verify', 'admin', 'authentic')
        with self.assertRaises(ReviewConflict):
            self.store.transition(second, 'release', 'admin', 'competing')
        self.assertEqual(self.store.retrieve('红灯')['outcome'], 'conflict')
        self.store.transition(key, 'resolve', 'admin', 'verified', other=second)
        self.store.transition(second, 'release', 'admin', 'supersession', other=key)
        self.assertEqual(self.store.inspect(key)['status'], 'superseded')
        self.assertEqual(self.store.resolve(old['id']), old)
        self.assertEqual(self.store.search('红灯')[0]['version'], '2')
        self.store.transition(second, 'withdraw', 'admin', 'end')
        self.assertFalse(self.store.search('红灯'))

    def test_exact_equipment_index_attestation_and_partial_index_failure(self):
        doc = dict(self.meta, body='设备记录', scope=None, retain=True)
        original = json.dumps(doc, ensure_ascii=False, indent=2).encode()
        self.store.import_legacy_json(original, 'operator')
        key = 'ENG-WORK@1'
        self.assertEqual((self.store.originals / digest(original)).read_bytes(), original)
        self.assertEqual(inventory(self.path)['legacy_engineering'], 0)
        self.release(key, 'verify')
        scope = {'asset_ids': ['P04-CAB']}
        self.store.transition(key, 'verify', 'admin', 'confirmed', attestation={'scope': scope})
        self.store.transition(key, 'release', 'admin', 'checked')
        self.assertEqual(self.store.retrieve('P04-CAB')['outcome'], 'insufficient_applicability')
        self.assertEqual(self.store.retrieve('P04-VENT', context=scope)['outcome'], 'no_match')
        self.assertTrue(self.store.search('p04_cab', context=scope))
        with self.store._db(write=True) as db:
            db.execute('DELETE FROM knowledge_fts')
        self.assertFalse(readiness(self.path)['lexical_synchronized'])
        with self.assertRaises(IndexNotReady):
            self.store.retrieve('P04-CAB', context=scope)
        self.store.rebuild()
        self.assertTrue(readiness(self.path)['lexical_synchronized'])
        self.assertTrue(self.store.search('P04-CAB', context=scope))

    def test_legacy_preflight_and_incompatible_reviewer(self):
        file = self.root / 'v1.db'
        reviewer = '老' * 101 + '\n姓名'
        with closing(sqlite3.connect(file)) as db, db:
            db.executescript(SCHEMA.read_text().split('-- Version 2')[0])
            db.executemany(
                'INSERT INTO documents(document_id,version,category,title,body,source,fixture,status,reviewed_by) '
                "VALUES(?,1,'guide','标题',?,'旧来源',0,'approved',?)",
                [('ENG-OLD', '原文', reviewer), ('ENG-LARGE', '段落\n\n' * 10001, 'name')],
            )
        original = digest(file.read_bytes())
        info = json.loads(subprocess.check_output(
            [sys.executable, '-m', 'roadwatch_rag', 'migrate', '--dry-run'],
            env={**os.environ, 'ROADWATCH_RAG_DB_PATH': str(file)}))
        with self.subTest('preflight'):
            self.assertEqual(info['unsupported_documents'], [
                dict(document_id='ENG-LARGE', version=1, reason='too_many_sections')])
        with self.subTest('rollback'), self.assertRaises(RagError):
            RagStore(file)
        self.assertEqual(digest(file.read_bytes()), original)
        with closing(sqlite3.connect(file)) as db, db:
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone(), ('ok',))
            db.execute("DELETE FROM documents WHERE document_id='ENG-LARGE'")
        for _ in range(2):
            store = RagStore(file)
            self.assertEqual(store.resolve('ENG-OLD@1#1')['text'], '标题\n原文')
            self.assertEqual(store.inspect('ENG-OLD@1')['history'][0]['actor'], 'migrate')
            with store._db() as db:
                self.assertEqual(db.execute('SELECT reviewed_by FROM documents').fetchone()[0], reviewer)

    def test_legacy_migration_keeps_original_refs_and_index(self):
        file = self.root / 'legacy.db'
        with closing(sqlite3.connect(file)) as db, db:
            db.executescript(SCHEMA.read_text().split('-- Version 2')[0])
            for doc, demo in [('ENG-LEGACY', 0), ('KB-TEST', 1)]:
                db.execute(
                    'INSERT INTO documents(document_id,version,category,title,body,source,fixture,status) '
                    "VALUES(?,1,'guide','标题','红灯复核','合成',?,'approved')",
                    (doc, demo),
                )
            db.execute("INSERT INTO embeddings VALUES('old','ENG-LEGACY',1,'[1]')")
        sha = digest(file.read_bytes())
        self.assertEqual(inventory(file)['version'], 1)
        self.assertEqual(digest(file.read_bytes()), sha)
        for _ in range(2):
            migrated = RagStore(file)
            self.assertEqual(inventory(file)['embeddings'], 1)
            self.assertEqual(migrated.resolve('KB-TEST@1#1')['text'], '标题\n红灯复核')
            self.assertEqual(migrated.resolve('ENG-LEGACY@1#1')['text'], '标题\n红灯复核')
            self.assertFalse(migrated.search('红灯'))
            self.assertEqual(len(migrated.inspect('ENG-LEGACY@1')['history']), 1)
        key = 'ENG-LEGACY@1'
        before = migrated.inspect(key)
        for name in ('submit', 'approve'):
            migrated.transition(key, name, 'operator', name)
        with self.assertRaises(ValueError):
            migrated.transition(key, 'verify', 'admin', 'missing')
        migrated.transition(
            key, 'verify', 'admin', 'confirmed', attestation={'scope': {'all': True}, 'authority': '示例'}
        )
        now = migrated.transition(key, 'release', 'admin', 'confirmed')
        self.assertNotEqual(before['digest'], now['digest'])
        self.assertEqual(migrated.search('红灯')[0]['id'], 'ENG-LEGACY@1#s1')
        original = migrated.resolve(key + '#1')
        section = migrated.resolve(key + '#s1')
        compact = {k: section[k] for k in original}
        with migrated._db() as db:
            for item in (original, compact):
                self.assertTrue(migrated.valid(db, [item], {}, legacy=True))
                self.assertFalse(migrated.valid(db, [item], {}))
                self.assertFalse(migrated.valid(db, [dict(item, text='changed')], {}, legacy=True))
                self.assertFalse(migrated.valid(db, [item], {}, legacy=True, require_permission=True,
                                                endpoint=ENDPOINT))

    def test_repeated_search_keeps_canonical_identity_and_rejects_changed_excerpts(self):
        prepare(self.store, self.meta | dict(body='红灯影像'))
        messages = []
        for i, phrase in enumerate(['影像', '红灯']):
            request = Message(
                'incident', str(i), 'analysis', 'rag', 'knowledge_request', '复核', dict(query=phrase)
            )
            messages.extend((request, answer_request(self.store, request)))
        self.assertEqual(len(knowledge_records(tuple(messages))), 1)
        messages[-1].payload['excerpts'][0]['text'] = '伪造'
        with self.assertRaises(ContractError):
            knowledge_records(tuple(messages))

    def test_permissions_endpoint_rebuild_and_generation(self):
        key = prepare(self.store, self.meta | dict(body='红灯影像'))
        with patch.object(self.store.embedder, 'embed', wraps=self.store.embedder.embed) as provider:
            permit(self.store, key)
            with self.assertRaises(EmbeddingError):
                self.store.index_vectors()
            with self.assertRaises(ValueError):
                self.store.transition(
                    key, 'permit', 'admin', 'deny', purpose='embedding', endpoint='https://other.invalid'
                )
            provider.assert_not_called()
            permit(self.store, key, 'embedding')
            self.assertEqual(self.store.index_vectors(), 1)
            provider.assert_called_once_with(['红灯影像'])
        self.assertTrue(
            readiness(self.path, (self.store.embedder, self.store.trusted))['vector_synchronized']
        )
        query = self.store.embedder.embed(['红灯影像'])[0]
        self.assertTrue(self.store.vector_candidates(query, {}))
        self.store.transition(key, 'revoke', 'admin', 'changed', purpose='embedding')
        with self.assertRaises(IndexNotReady):
            self.store.vector_candidates(query, {})
        self.assertTrue(self.store.search('红灯'))
        s = load(
            self.root,
            {},
            {
                'rag.db_path': str(self.path),
                'swarm.enabled': True,
                'security.mode': 'local_trusted',
                'model.base_url': ENDPOINT,
                'model.analysis_model': 'test',
                'model.summarize_model': 'test',
            },
        )
        self.assertFalse(live_problem(s))
        self.store.transition(key, 'withdraw', 'admin', 'last withdrawal')
        self.assertFalse(readiness(self.path)['ready'])
        self.assertEqual(self.store.retrieve('红灯')['outcome'], 'no_corpus')
        self.assertFalse(live_problem(s))
        self.assertNotIn('红灯', str(readiness(self.path)))

    def test_fixture_acceptance(self):
        data = dataset('knowledge')
        benchmark = Benchmark(self.root, data)
        results = []
        for case in data['cases']:
            with self.subTest(case=case['case_id']), tempfile.TemporaryDirectory() as root:
                result = benchmark.run(case, root)
                self.assertTrue(result['passed'], result)
                results.append(result)
        scores = metrics(results)
        self.assertGreaterEqual(scores['positive_queries'], 24)
        self.assertGreaterEqual(scores['negative_queries'], 12)
        self.assertGreaterEqual(scores['lexical_recall_3'], 0.85)
        self.assertGreaterEqual(scores['lexical_mrr_3'], 0.80)
        self.assertEqual(scores['applicability_accuracy'], 1)
        self.assertGreater(scores['citations_checked'], 0)
        for metric in (
            'invalid_citations',
            'ineligible_hits',
            'accepted_fabrications',
            'unauthorized_transmissions',
            'unsupported_decisions',
            'silent_conflicts',
        ):
            self.assertEqual(scores[metric], 0)
