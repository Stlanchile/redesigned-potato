"""Versioned knowledge documents, semantic retrieval, and lesson review."""

import json
import math
from roadwatch_config import load
import re
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from incident_agents.contracts import BOOLEAN, STRING, array, choices, object_schema, validate
from robot_gateway import utc_now

from .bundled import BUNDLED_ENTRIES, BUNDLED_VERSION
from .embeddings import ApiEmbedder, Embedder, RagError, unit_vectors


DEFAULT_DB = Path(__file__).resolve().parent.parent / 'data' / 'rag' / 'knowledge.sqlite3'
DEFAULT_MIN_SIMILARITY = 0.40
SCHEMA = Path(__file__).with_name('schema.sql')
LATEST_APPROVED = """
    SELECT document_id, MAX(version) AS version
    FROM documents WHERE status = 'approved' GROUP BY document_id
"""
LESSON = object_schema(title=STRING, body=STRING, evidence_refs=array(STRING), fixture=BOOLEAN,
                       incident_id=STRING, work_order_id=STRING, status=choices('pending_review'))


class IndexNotReady(RagError):
    """Build the index for the current provider and model before searching."""


class NoEligibleKnowledge(RagError):
    """No approved material is eligible for this incident and execution mode."""


class ReviewConflict(RagError):
    """The lesson has already received a conflicting review or submission."""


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


class RagStore:
    def __init__(self, path: str | Path, embedder: Embedder,
                 min_similarity: float = DEFAULT_MIN_SIMILARITY):
        if not 0 <= min_similarity <= 1:
            raise ValueError('RAG minimum similarity must be between 0 and 1')
        self.path = Path(path)
        self.embedder = embedder
        self.profile = embedder.profile
        self.min_similarity = min_similarity
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript(SCHEMA.read_text(encoding='utf-8'))

    @classmethod
    def from_env(cls, settings=None):
        settings = settings or load()
        store = cls(settings['rag.db_path'], ApiEmbedder.from_env(settings),
                   settings['rag.min_similarity'])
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
                inserted += 1
        return inserted

    def import_reviewed(self, document, reviewer):
        """Register an already approved engineering source through the deployment CLI."""
        fields = ('category', 'title', 'body', 'source')
        if (not isinstance(document, dict) or set(document) != {'document_id', 'version', *fields}
                or not isinstance(document['document_id'], str)
                or not re.fullmatch(r'ENG-[A-Za-z0-9_-]{1,80}', document['document_id'])
                or type(document['version']) is not int or not 0 < document['version'] <= 2147483647
                or not reviewer.strip() or any(not isinstance(document[k], str) or
                not document[k].strip() for k in fields)):
            raise ValueError('Expected versioned ENG document, category, title, body, source and reviewer')
        key = document['document_id'], document['version']
        values = tuple(document[k] for k in fields) + (reviewer.strip(),)
        with self._db(write=True) as db:
            prior = db.execute('SELECT category,title,body,source,reviewed_by FROM documents '
                               'WHERE document_id=? AND version=?', key).fetchone()
            if prior:
                if tuple(prior) != values:
                    raise ReviewConflict('Changed documents require a new version')
                return key
            db.execute("INSERT INTO documents(document_id,version,category,title,body,source,reviewed_by,"
                       "reviewed_at,fixture,status) VALUES(?,?,?,?,?,?,?,?,0,'approved')",
                       (*key,*values,utc_now()))
        return key

    def _latest(self, db):
        return db.execute(
            f'SELECT d.*, e.vector FROM documents d JOIN ({LATEST_APPROVED}) latest '
            'USING (document_id, version) LEFT JOIN embeddings e ON '
            'e.document_id = d.document_id AND e.version = d.version AND e.profile = ? '
            'ORDER BY d.document_id', (self.profile,),
        ).fetchall()

    def build_index(self) -> int:
        """Embed a stable corpus snapshot and replace this model's index atomically."""
        with self._db() as db:
            documents = self._latest(db)
        vectors = unit_vectors(self.embedder, [embedding_text(row) for row in documents]) if documents else []
        keys = [(row['document_id'], row['version']) for row in documents]
        with self._db(write=True) as db:
            latest_keys = [(row['document_id'], row['version']) for row in self._latest(db)]
            if latest_keys != keys:
                raise IndexNotReady('Approved knowledge changed during indexing. Retry the index build.')
            db.execute('DELETE FROM embeddings WHERE profile = ?', (self.profile,))
            db.executemany(
                'INSERT INTO embeddings VALUES (?, ?, ?, ?)',
                [(self.profile, *key, json.dumps(vector)) for key, vector in zip(keys, vectors)],
            )
        return len(vectors)

    limit = 3
    allow_fixtures = True

    def search(self, query: str, *, exclude_incident_id: str | None = None, include_fixture: bool = True,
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
                'SELECT * FROM documents WHERE document_id = ? AND version = ?',
                (document_id, version),
            ).fetchone()
        if row is None:
            return None
        document = dict(row)
        document['fixture'] = bool(row['fixture'])
        document['evidence_refs'] = json.loads(row['evidence_refs'])
        return document

    def pending_lessons(self, after: str = '', limit: int = 50) -> tuple[list[dict], str | None]:
        if not 1 <= limit <= 100:
            raise ValueError('Lesson page size must be between 1 and 100')
        with self._db() as db:
            rows = db.execute(
                'SELECT document_id, title, body, fixture, incident_id, work_order_id, evidence_refs '
                "FROM documents WHERE status = 'pending_review' AND work_order_id IS NOT NULL "
                'AND document_id > ? ORDER BY document_id LIMIT ?', (after, limit + 1),
            ).fetchall()
        lessons = [dict(row, fixture=bool(row['fixture']), evidence_refs=json.loads(row['evidence_refs']))
                   for row in rows[:limit]]
        return lessons, rows[limit - 1]['document_id'] if len(rows) > limit else None

    def submit_lesson(self, candidate: dict) -> str:
        validate(LESSON, candidate)
        refs = candidate['evidence_refs']
        if not refs or len(set(refs)) != len(refs):
            raise ValueError('Lesson evidence references must be nonempty and distinct')
        key = (candidate['incident_id'], candidate['work_order_id'])
        content = (candidate['title'], candidate['body'], int(candidate['fixture']),
                   json.dumps(sorted(refs), ensure_ascii=False))
        with self._db(write=True) as db:
            current = db.execute(
                'SELECT document_id, title, body, fixture, evidence_refs FROM documents '
                'WHERE incident_id = ? AND work_order_id = ?', key,
            ).fetchone()
            if current is not None:
                if tuple(current)[1:] != content:
                    raise ReviewConflict('This incident work order already has a different lesson')
                return current['document_id']
            document_id = 'EXP-' + uuid4().hex
            db.execute(
                'INSERT INTO documents (document_id, version, category, source, status, '
                'incident_id, work_order_id, title, body, fixture, evidence_refs) '
                "VALUES (?, 1, 'experience', '复盘智能体', 'pending_review', ?, ?, ?, ?, ?, ?)",
                (document_id, *key, *content),
            )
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
        with self._db() as db:
            row = self._lesson(db, document_id)
        if row['status'] == status:
            return status
        if row['status'] != 'pending_review':
            raise ReviewConflict('Lesson already has a different review decision')

        vector = unit_vectors(self.embedder, [embedding_text(row)])[0] if approve else None
        with self._db(write=True) as db:
            current = self._lesson(db, document_id)
            if current['status'] == status:
                return status
            if current['status'] != 'pending_review':
                raise ReviewConflict('Lesson already has a different review decision')
            if vector is not None:
                reference = db.execute(
                    'SELECT vector FROM embeddings WHERE profile = ? LIMIT 1', (self.profile,),
                ).fetchone()
                if reference is not None and len(json.loads(reference['vector'])) != len(vector):
                    raise IndexNotReady('Embedding dimensions changed. Rebuild the current index.')
                db.execute('INSERT INTO embeddings VALUES (?, ?, ?, ?)',
                           (self.profile, document_id, current['version'], json.dumps(vector)))
            db.execute(
                'UPDATE documents SET status = ?, reviewed_by = ?, reviewed_at = ? '
                'WHERE document_id = ? AND version = ?',
                (status, reviewer.strip(), utc_now(), document_id, current['version']),
            )
        return status
