"""Synthetic sources in disposable stores. No provider or deployment settings are used."""

import hashlib
import math
import time
from pathlib import Path

from roadwatch_rag import RagStore
from roadwatch_rag.embeddings import unit_vectors
from roadwatch_rag.extraction import canonical, digest, terms

from .common import dataset_hash

ENDPOINT = 'https://synthetic.invalid/v1'


class SyntheticVectors:
    profile = 'term-hash-v1'
    base_url = ENDPOINT

    def embed(self, texts):
        vectors = []
        for text in texts:
            vector = [0.0] * 512 + [0.01]
            for word in terms(text).split():
                bucket = int(hashlib.sha256(word.encode()).hexdigest()[:8], 16) % 512
                vector[bucket] += 1
            vectors.append(vector)
        return vectors


def prepare(store, doc):
    data = dict(doc)
    stop = data.pop('lifecycle', 'released')
    key = '%s@%s' % store.import_reviewed(data, 'synthetic')
    for action, status in [
        ('submit', 'draft'),
        ('approve', 'pending_review'),
        ('verify', 'approved'),
        ('release', 'verified'),
    ]:
        if stop == status:
            return key
        if action == 'approve' and stop == 'rejected':
            store.transition(key, 'reject', 'operator', 'synthetic')
            return key
        prior = key.rsplit('@', 1)[0] + '@1' if data['version'] == 2 else None
        store.transition(
            key,
            action,
            'operator' if action == 'approve' else 'admin',
            'synthetic',
            other=prior if action == 'release' else None,
        )
    if stop == 'withdrawn':
        store.transition(key, 'withdraw', 'admin', 'synthetic')
    return key


def permit(store, key, purpose='model'):
    store.transition(key, 'permit', 'admin', 'synthetic', purpose=purpose, endpoint=ENDPOINT)


def frozen_3dd1524(query, documents, embedder, threshold, limit):
    """Original whole-document cosine threshold, historical-case tie break and limit."""
    [vector] = unit_vectors(embedder, [query.strip()])
    ranked = []
    for row, indexed in documents:
        score = math.fsum(a * b for a, b in zip(vector, indexed))
        if score >= threshold:
            ranked.append((score, row))
    ranked.sort(key=lambda match: (-match[0], match[1]['category'] == 'case', match[1]['document_id']))
    return [f'{row["document_id"]}@{row["version"]}#1' for _, row in ranked[:limit]]


def rrf(*lists):
    scores = {}
    for items in lists:
        for rank, ref in enumerate(items, 1):
            scores[ref] = scores.get(ref, 0) + 1 / (60 + rank)
    return sorted(scores, key=lambda ref: -scores[ref])


def score(ids, relevant):
    if not relevant:
        return dict(recall=None, mrr=None)
    keys = [key.partition('#')[0] for key in ids]
    return dict(
        recall=len(set(keys) & set(relevant)) / len(relevant),
        mrr=next((1 / i for i, key in enumerate(keys, 1) if key in relevant), 0),
    )


class Benchmark:
    def __init__(self, folder, data):
        self.folder = folder
        self.config = dict(
            baseline='3dd1524',
            embedding=SyntheticVectors.profile,
            min_similarity=0.4,
            lexical='fts5-bm25',
            rrf_k=60,
            limit=3,
            corpus_hash=dataset_hash(data['corpus']),
        )
        self.store = store = RagStore(
            Path(folder) / 'knowledge.db', SyntheticVectors(), trusted={'embedding': ENDPOINT}
        )
        self.approved = set(data['eligible_revisions'])
        self.sources = {}
        for doc in data['corpus']:
            key = prepare(store, doc)
            self.sources[key] = {k: v for k, v in doc.items() if k != 'lifecycle'}
            if key in self.approved:
                permit(store, key, 'embedding')
        store.transition('ENG-CLASHA@1', 'conflict', 'operator', 'synthetic', other='ENG-CLASHB@1')
        store.submit_lesson(
            dict(
                title='待审经验孤例',
                body='待审经验孤例',
                incident_id='test',
                work_order_id='test',
                fixture=False,
                evidence_refs=['one'],
                status='pending_review',
            )
        )
        store.index_vectors()
        self.documents = {}
        with store._db() as db:
            eligible, _ = store._eligible(db, {}, browse=True)
            if set(eligible) != self.approved:
                raise ValueError('Release eligibility differs from corpus labels')
            for row in db.execute(
                'SELECT d.*,r.revision FROM documents d JOIN revisions r USING(document_id,version)'
            ):
                if row['revision'] not in self.approved:
                    continue
                [v] = unit_vectors(store.embedder, [row['title'] + '\n' + row['body']])
                self.documents[row['revision']] = row, v

    def applicable(self, context):
        """Independent labels for the synthetic scopes, including empty or wrong context."""
        for key in self.approved:
            scope = self.sources[key]['scope']
            if scope.get('all') or all(
                any(v in context.get(k, []) for v in values) for k, values in scope.items()
            ):
                yield key

    def exact(self, hit):
        source = self.sources.get(hit['id'].partition('#')[0])
        if not source or hit['fixture'] or hit['page'] is not None:
            return False
        return (
            self.store.resolve(hit['id']) == hit
            and source['body'][hit['start_offset'] : hit['end_offset']] == hit['text']
            and hit['source_sha256'] == digest(canonical(source))
            and hit['sha256'] == digest(hit['text'])
            and str(source['version']) == hit['version']
            and all(
                hit[k] == source.get(k)
                for k in (
                    'document_id',
                    'title',
                    'source',
                    'category',
                    'authority',
                    'publisher',
                    'scope',
                    'edition',
                    'identifier',
                )
            )
        )

    def run(self, case, folder):
        if 'scenario' in case:
            from .knowledge_workflow import workflow

            return workflow(Path(folder), case['scenario'])
        query, context, store = case['query'], case['context'], self.store
        relevant = case.get('relevant', [])
        start = time.perf_counter_ns()
        with store._db() as db:
            eligible, _ = store._eligible(db, context)
        baseline = frozen_3dd1524(query, [self.documents[k] for k in eligible], store.embedder, 0.4, 3)
        baseline_time = time.perf_counter_ns() - start
        start = time.perf_counter_ns()
        result = store.retrieve(query, context=context)
        lexical_time = time.perf_counter_ns() - start
        hits = result['excerpts']
        lexical = [h['id'] for h in hits]
        [vector] = unit_vectors(store.embedder, [query])
        candidates = store.vector_candidates(vector, context)
        hybrid = rrf(lexical, [h['id'] for h in candidates])[:3]
        hybrid_time = time.perf_counter_ns() - start
        rankings = {
            name: dict(ids=ids, latency_ms=round(ns / 1e6, 3), **score(ids, relevant))
            for name, ids, ns in [
                ('baseline', baseline, baseline_time),
                ('lexical', lexical, lexical_time),
                ('hybrid', hybrid, hybrid_time),
            ]
        }
        invalid = sum(not self.exact(h) for h in hits + candidates)
        labeled = set(self.applicable(context))
        leaks = sum(
            ref.partition('#')[0] not in labeled for method in rankings.values() for ref in method['ids']
        )
        applicable = result['outcome'] == case['outcome'] and set(eligible) == labeled
        section = any(h['section'] == case.get('section') and h['id'].split('#')[0] in relevant for h in hits)
        return dict(
            status='executed',
            outcome=result['outcome'],
            rankings=rankings,
            applicability_correct=applicable,
            invalid_citations=invalid,
            ineligible_hits=leaks,
            citations_checked=len(hits) + len(candidates),
            section_hit=section if relevant else None,
            passed=bool(applicable and not invalid and not leaks and (section if relevant else not hits)),
        )


def metrics(rows):
    result = {}
    positives = [r for r in rows if r.get('section_hit') is not None]
    queries = [r for r in rows if 'rankings' in r]
    if positives:
        for method in ('baseline', 'lexical', 'hybrid'):
            for metric in ('recall', 'mrr'):
                result[f'{method}_{metric}_3'] = sum(r['rankings'][method][metric] for r in positives) / len(
                    positives
                )
        delta = [
            result[f'hybrid_{k}_3'] - max(result[f'baseline_{k}_3'], result[f'lexical_{k}_3'])
            for k in ('recall', 'mrr')
        ]
        result['hybrid_qualified'] = (
            len(positives) >= 24
            and len(queries) - len(positives) >= 12
            and max(delta) >= 0.02
            and min(delta) >= 0
            and all(r.get('passed') for r in rows)
        )
    if queries:
        result.update(
            positive_queries=len(positives),
            negative_queries=len(queries) - len(positives),
            applicability_accuracy=sum(r['applicability_correct'] for r in queries) / len(queries),
        )
    for key in (
        'citations_checked',
        'invalid_citations',
        'ineligible_hits',
        'accepted_fabrications',
        'unauthorized_transmissions',
        'unsupported_decisions',
        'silent_conflicts',
    ):
        observed = [r[key] for r in rows if key in r]
        if observed:
            result[key] = sum(observed)
    return result
