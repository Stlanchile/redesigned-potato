"""Versioned knowledge documents, semantic retrieval, and lesson review."""

import json
import math
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from incident_agents.contracts import (
    BOOLEAN,
    STRING,
    array,
    choices,
    object_schema,
    validate,
)
from roadwatch_config import load
from roadwatch_time import utc_now

from .bundled import BUNDLED_ENTRIES, BUNDLED_VERSION
from .embeddings import Embedder, RagError, unit_vectors
from .governance import ReviewConflict
from .governance import status as revision_status
from .retrieval import IndexNotReady, NoEligibleKnowledge, Retrieval

DEFAULT_DB = Path(__file__).resolve().parent.parent / 'data' / 'rag' / 'knowledge.sqlite3'
DEFAULT_MIN_SIMILARITY = 0.40
SCHEMA = Path(__file__).with_name('schema.sql')
LATEST_APPROVED = """
    SELECT document_id, MAX(version) AS version
    FROM documents WHERE status = 'approved' AND fixture=1 AND work_order_id IS NULL
    AND document_id NOT LIKE 'ENG-%' GROUP BY document_id
"""
LESSON = object_schema(title=STRING, body=STRING, evidence_refs=array(STRING), fixture=BOOLEAN,
                       incident_id=STRING, work_order_id=STRING, status=choices('pending_review'))


def validate_lesson(candidate):
    if not isinstance(candidate, dict):
        raise ValueError('Invalid lesson candidate')
    origins = candidate.get('knowledge_refs', [])
    validate(array(STRING), origins)
    validate(LESSON, {k: v for k, v in candidate.items() if k != 'knowledge_refs'})
    refs = candidate['evidence_refs']
    if (len(candidate['body']) > 4000 or len(candidate['title']) > 200 or max(len(origins), len(refs)) > 100
            or any(len(ref) > 200 for ref in [*origins, *refs, candidate['incident_id'], candidate['work_order_id']])):
        raise ValueError('Lesson is too long')
    origins = json.dumps(sorted(set(origins)))
    if not refs or len(set(refs)) != len(refs):
        raise ValueError('Lesson evidence references must be nonempty and distinct')
    return origins, refs


def excerpt(row: sqlite3.Row) -> dict:
    return {
        'id': f"{row['document_id']}@{row['version']}#1",
        'document_id': row['document_id'],
        'version': str(row['version']),
        'text': embedding_text(row), 'source': row['source'],
        'fixture': bool(row['fixture']),
    }


def embedding_text(row: sqlite3.Row) -> str:
    return row['title'] + '\n' + row['body']


def trusted_endpoints(settings):
    endpoints = {}
    for purpose, prefix, url in [('model','model','model.base_url'), ('embedding','rag','rag.embedding_base_url')]:
        endpoint = settings[url].rstrip('/')
        if endpoint and endpoint == settings[prefix + '.trusted_base_url'].rstrip('/'):
            endpoints[purpose] = endpoint
    return endpoints


class RagStore(Retrieval):
    def __init__(self, path: str | Path, embedder: Embedder | None = None,
                 min_similarity: float = DEFAULT_MIN_SIMILARITY, *, trusted=None):
        if not 0 <= min_similarity <= 1:
            raise ValueError('RAG minimum similarity must be between 0 and 1')
        self.path = Path(path)
        self.embedder = embedder
        self.profile = embedder.profile if embedder else None
        self.trusted = dict(trusted or {})
        self.min_similarity = min_similarity
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            db.executescript('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;\n' + SCHEMA.read_text(encoding='utf-8'))
            with db:
                self._migrate(db)

    @classmethod
    def from_env(cls, settings=None):
        settings = settings or load()
        store = cls(settings['rag.db_path'], None, settings['rag.min_similarity'],
                    trusted=trusted_endpoints(settings))
        store.limit = settings['rag.limit']
        store.allow_fixtures = settings.profile != 'production'
        return store

    @contextmanager
    def _db(self, *, write=False):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys = ON')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db

    def seed(self) -> int:
        """Add the bundled corpus release. Equal retries do no work."""
        inserted = 0
        with self._db(write=True) as db:
            for document_id, *fields in BUNDLED_ENTRIES:
                current = db.execute(
                    'SELECT category, title, body, source, fixture, status FROM documents '
                    'WHERE document_id = ? AND version = ?', (document_id, BUNDLED_VERSION),
                ).fetchone()
                values = (*fields, 1, 'approved')
                if current is not None:
                    if tuple(current) != values:
                        raise RagError(f'Seed content changed without a version bump: {document_id}')
                    continue
                db.execute(
                    'INSERT INTO documents '
                    '(document_id, version, category, title, body, source, fixture, status) '
                    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)', (document_id, BUNDLED_VERSION, *values),
                )
                db.execute("UPDATE revisions SET state='superseded' WHERE document_id=? AND state='released'",
                           (document_id,))
                self._register_existing(db, db.execute('SELECT * FROM documents WHERE document_id=? AND version=?',
                                                       (document_id, BUNDLED_VERSION)).fetchone(), 'seed')
                inserted += 1
        return inserted

    def _latest(self, db):
        return db.execute(
            f'SELECT d.*, e.vector FROM documents d JOIN ({LATEST_APPROVED}) latest '
            'USING (document_id, version) LEFT JOIN embeddings e ON '
            'e.document_id = d.document_id AND e.version = d.version AND e.profile = ? '
            'ORDER BY d.document_id', (self.profile,),
        ).fetchall()

    def build_index(self) -> int:
        """Legacy vector baseline for bundled demonstration records only."""
        if not self.embedder:
            raise IndexNotReady('No vector provider configured')
        with self._db() as db:
            documents = self._latest(db)
        vectors = unit_vectors(self.embedder, [embedding_text(row) for row in documents]) if documents else []
        keys = [(row['document_id'], row['version']) for row in documents]
        with self._db(write=True) as db:
            latest_keys = [(row['document_id'], row['version']) for row in self._latest(db)]
            if latest_keys != keys:
                raise IndexNotReady('Approved knowledge changed during indexing. Retry the index build.')
            db.executemany('DELETE FROM embeddings WHERE profile=? AND document_id=? AND version=?',
                           [(self.profile, *key) for key in keys])
            db.executemany(
                'INSERT INTO embeddings VALUES (?, ?, ?, ?)',
                [(self.profile, *key, json.dumps(vector)) for key, vector in zip(keys, vectors)],
            )
        return len(vectors)

    limit = 3
    allow_fixtures = True

    def search_vector(self, query: str, *, exclude_incident_id: str | None = None, include_fixture: bool = True,
               require_corpus: bool = False) -> list[dict]:
        if not isinstance(query, str) or not query.strip():
            raise ValueError('Search needs a nonempty query')
        with self._db() as db:
            documents = self._latest(db)
        if not include_fixture or not self.allow_fixtures:
            documents = [row for row in documents if not row['fixture']]
        if any(row['vector'] is None for row in documents):
            raise IndexNotReady('Run the index build for the configured embedding endpoint and model')
        candidates = [row for row in documents
                      if exclude_incident_id is None or row['incident_id'] != exclude_incident_id]
        if not candidates:
            if require_corpus:
                raise NoEligibleKnowledge()
            return []
        [vector] = unit_vectors(self.embedder, [query.strip()])
        ranked = []
        for row in candidates:
            indexed = json.loads(row['vector'])
            if len(indexed) != len(vector):
                raise IndexNotReady('Embedding dimensions changed. Rebuild the current index.')
            score = math.fsum(a * b for a, b in zip(vector, indexed))
            if score >= self.min_similarity:
                ranked.append((score, row))
        ranked.sort(key=lambda match: (-match[0], match[1]['category'] == 'case',
                                       match[1]['document_id']))
        return [excerpt(row) for _, row in ranked[:self.limit]]

    def get_document(self, document_id: str, version: int) -> dict | None:
        """Resolve an exact cited version, even after it leaves the search index."""
        with self._db() as db:
            row = db.execute(
                'SELECT d.*,o.knowledge_refs,r.state,r.metadata FROM documents d '
                'LEFT JOIN lesson_origins o USING(document_id) LEFT JOIN revisions r USING(document_id,version) '
                'WHERE document_id = ? AND version = ?',
                (document_id, version),
            ).fetchone()
        if row is None:
            return None
        document = dict(row)
        document['lifecycle'] = revision_status(row) if row['state'] else row['status']
        del document['state'], document['metadata']
        document['fixture'] = bool(row['fixture'])
        document['evidence_refs'] = json.loads(row['evidence_refs'])
        document['knowledge_refs'] = json.loads(row['knowledge_refs'] or '[]')
        return document

    def precedent(self, document_id, event, order):
        with self._db() as db:
            row = db.execute(
                "SELECT document_id,version,body FROM documents WHERE document_id=? AND incident_id=? "
                "AND work_order_id=? AND status='approved' AND fixture=1 AND category='experience'",
                (document_id, event, order)).fetchone()
            if row:
                key = f"{document_id}@{row['version']}"
                eligible, _ = self._eligible(db, {}, include_fixture=True, revisions={key})
                if key in eligible:
                    return dict(row)

    def pending_lessons(self, after: str = '', limit: int = 50) -> tuple[list[dict], str | None]:
        if not 1 <= limit <= 100:
            raise ValueError('Lesson page size must be between 1 and 100')
        with self._db() as db:
            rows = db.execute(
                'SELECT document_id, title, body, fixture, incident_id, work_order_id, evidence_refs, knowledge_refs '
                "FROM documents LEFT JOIN lesson_origins USING(document_id) WHERE status = 'pending_review' AND work_order_id IS NOT NULL "
                'AND document_id > ? ORDER BY document_id LIMIT ?', (after, limit + 1),
            ).fetchall()
        lessons = [dict(row, fixture=bool(row['fixture']), knowledge_refs=json.loads(row['knowledge_refs'] or '[]'), evidence_refs=json.loads(row['evidence_refs']))
                   for row in rows[:limit]]
        return lessons, rows[limit - 1]['document_id'] if len(rows) > limit else None

    def submit_lesson(self, candidate: dict) -> str:
        return self._lesson_id(candidate, create=True)

    def matching_lesson(self, candidate: dict) -> str | None:
        return self._lesson_id(candidate, create=False)

    def _lesson_id(self, candidate, *, create):
        origins, refs = validate_lesson(candidate)
        key = (candidate['incident_id'], candidate['work_order_id'])
        content = (candidate['title'], candidate['body'], int(candidate['fixture']),
                   json.dumps(sorted(refs), ensure_ascii=False))
        with self._db(write=create) as db:
            current = db.execute(
                'SELECT document_id, title, body, fixture, evidence_refs FROM documents '
                'WHERE incident_id = ? AND work_order_id = ?', key,
            ).fetchone()
            if current is not None:
                prior = db.execute('SELECT knowledge_refs FROM lesson_origins WHERE document_id=?',
                                   (current['document_id'],)).fetchone()
                if tuple(current)[1:] != content or (prior[0] if prior else '[]') != origins:
                    raise ReviewConflict('This incident work order already has a different lesson')
                return current['document_id']
            if not create:
                return None
            document_id = 'EXP-' + uuid4().hex
            db.execute(
                'INSERT INTO documents (document_id, version, category, source, status, '
                'incident_id, work_order_id, title, body, fixture, evidence_refs) '
                "VALUES (?, 1, 'experience', '复盘智能体', 'pending_review', ?, ?, ?, ?, ?, ?)",
                (document_id, *key, *content),
            )
            db.execute('INSERT INTO lesson_origins VALUES(?,?)', (document_id, origins))
        return document_id

    def _lesson(self, db, document_id):
        row = db.execute(
            'SELECT * FROM documents WHERE document_id = ? AND work_order_id IS NOT NULL',
            (document_id,),
        ).fetchone()
        if row is None:
            raise ValueError('Unknown lesson ID')
        return row

    def review_lesson(self, document_id: str, *, approve: bool, reviewer: str) -> str:
        if type(approve) is not bool or not reviewer.strip():
            raise ValueError('Review needs an approval decision and reviewer')
        status = 'approved' if approve else 'rejected'
        with self._db(write=True) as db:
            current = self._lesson(db, document_id)
            if current['status'] == status:
                return status
            if current['status'] != 'pending_review':
                raise ReviewConflict('Lesson already has a different review decision')
            db.execute(
                'UPDATE documents SET status = ?, reviewed_by = ?, reviewed_at = ? '
                'WHERE document_id = ? AND version = ?',
                (status, reviewer.strip(), utc_now(), document_id, current['version']),
            )
            if approve:
                self._register_existing(db, self._lesson(db, document_id), 'approve_lesson')
        return status
