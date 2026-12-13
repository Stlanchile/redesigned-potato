"""Local section retrieval and optional, independently permissioned vector generations."""

import json
import math
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path

from roadwatch_time import utc_now

from .embeddings import EmbeddingError, RagError, unit_vectors
from .extraction import canonical, clean, digest, terms
from .governance import (
    Governance,
    details,
    has_conflict,
    index_terms,
    inventory,
    revision_row,
    role,
    seal,
    status,
    write_index,
)


class IndexNotReady(RagError):
    """The requested index is absent or its generation is obsolete."""


class NoEligibleKnowledge(RagError):
    """No material is eligible for this incident."""


def applicability(scope, context):
    if not scope:
        return 'unknown_scope'
    if scope.get('all'):
        return '通用范围已核实'
    matches = []
    for dimension, values in scope.items():
        actual = context.get(dimension, ())
        if not actual:
            return 'missing_scope'
        common = set(values).intersection(actual)
        if not common:
            return 'wrong_scope'
        matches.append(dimension + ' = ' + ', '.join(sorted(common)))
    return ' · '.join(matches)


def citation(row, chunk):
    meta = details(row)
    return dict(
        id=chunk['id'],
        document_id=row['document_id'],
        version=str(row['version']),
        text=chunk['text'],
        source=meta['source'],
        title=meta['title'],
        fixture=meta['fixture'],
        category=meta['category'],
        role=role(meta['category']),
        authority=meta['authority'],
        edition=meta['edition'],
        publisher=meta['publisher'],
        identifier=meta['identifier'],
        effective_from=meta['effective_from'],
        effective_until=meta['effective_until'],
        scope=meta['scope'],
        section=chunk['section'],
        page=chunk['page'],
        start_offset=chunk['start_offset'],
        end_offset=chunk['end_offset'],
        sha256=chunk['sha256'],
        revision_digest=seal(row),
        source_sha256=row['source_sha256'],
        review='demonstration' if meta['fixture'] else 'approved',
        release='released',
    )


def synchronized(db, *, verify_terms=False):
    try:
        if (
            db.execute('SELECT count(*) FROM knowledge_fts').fetchone()[0]
            != db.execute('SELECT count(*) FROM chunks').fetchone()[0]
            or db.execute(
                'SELECT 1 FROM chunks c LEFT JOIN knowledge_fts f ON c.rowid=f.rowid WHERE f.rowid IS NULL'
            ).fetchone()
        ):
            return False
        if verify_terms:
            for row in db.execute(
                'SELECT c.section,c.text,r.metadata,r.attestation,f.heading,f.content '
                'FROM chunks c JOIN revisions r USING(revision) JOIN knowledge_fts f ON c.rowid=f.rowid'
            ):
                if index_terms(details(row), row['section'], row['text']) != (row['heading'], row['content']):
                    return False
        return True
    except sqlite3.OperationalError:
        return False


def lexical(db, query, keys, limit):
    words = list(dict.fromkeys(terms(query).split()))[:128]
    if not words or not keys:
        return []
    try:
        return db.execute(
            'SELECT c.*, bm25(knowledge_fts, 3, 1) AS score FROM knowledge_fts '
            'JOIN chunks c ON c.rowid=knowledge_fts.rowid '
            'WHERE knowledge_fts MATCH ? AND c.revision IN (SELECT value FROM json_each(?)) '
            'ORDER BY score,c.id LIMIT ?',
            (' OR '.join(f'"{w}"' for w in words), canonical(list(keys)), limit),
        ).fetchall()
    except sqlite3.OperationalError:
        raise IndexNotReady('Local section index unavailable') from None


class Retrieval(Governance):
    def _eligible(self, db, context, include_fixture=False, exclude_incident_id=None, *, browse=False,
                  revisions=None):
        eligible, excluded = {}, {}
        sql = (
            'SELECT r.*,d.incident_id FROM revisions r JOIN documents d USING(document_id,version) '
            "WHERE r.state='released' AND (d.fixture=0 OR ?)"
        )
        params = [include_fixture and self.allow_fixtures]
        if revisions is not None:
            sql += ' AND r.revision IN (SELECT value FROM json_each(?))'
            params.append(json.dumps(sorted(revisions)))
        for row in db.execute(sql, params):
            key = row['revision']
            if status(row) != 'released' or (
                exclude_incident_id and row['incident_id'] == exclude_incident_id
            ):
                continue
            if not db.execute('SELECT 1 FROM releases WHERE revision=?', (key,)).fetchone():
                continue
            scope = (
                '人工查阅，未核对事件适用范围' if browse else applicability(details(row)['scope'], context)
            )
            if scope in ('missing_scope', 'wrong_scope', 'unknown_scope'):
                excluded[key] = scope
            elif has_conflict(db, key):
                excluded[key] = 'conflict'
            elif not self.intact(db, row):
                excluded[key] = 'integrity_failure'
            else:
                eligible[key] = row, scope
        return eligible, excluded

    def retrieve(
        self,
        query,
        *,
        context=None,
        include_fixture=False,
        exclude_incident_id=None,
        limit=None,
        browse=False,
    ):
        query = clean(query, 600)
        limit = self.limit if limit is None else min(limit, self.limit)
        with self._db() as db:
            if not synchronized(db):
                raise IndexNotReady('Local section index unavailable')
            eligible, excluded = self._eligible(
                db, context or {}, include_fixture, exclude_incident_id, browse=browse
            )
            reason = 'no_match' if eligible or excluded else 'no_corpus'
            for group, code in [
                (('conflict',), 'conflict'),
                (('integrity_failure',), 'integrity_failure'),
                (('missing_scope', 'unknown_scope'), 'insufficient_applicability'),
                (('wrong_scope',), 'wrong_equipment'),
            ]:
                if lexical(db, query, [k for k, v in excluded.items() if v in group], 1):
                    reason = code
                    break
            hits = [] if reason in ('conflict', 'integrity_failure') else lexical(db, query, eligible, limit)
            excerpts, matches = [], []
            for i, chunk in enumerate(hits, 1):
                row, why = eligible[chunk['revision']]
                excerpts.append(citation(row, chunk))
                matches.append(dict(id=chunk['id'], rank=i, applicability=why, method='fts5'))
            return dict(excerpts=excerpts, matches=matches, outcome='matched' if hits else reason)

    def search(
        self, query, *, context=None, include_fixture=False, exclude_incident_id=None, require_corpus=False
    ):
        result = self.retrieve(
            query, context=context, include_fixture=include_fixture, exclude_incident_id=exclude_incident_id
        )
        if require_corpus and result['outcome'] == 'no_corpus':
            raise NoEligibleKnowledge()
        return result['excerpts']

    def resolve(self, ref):
        """Return the exact cited version. Historical resolution never selects a replacement."""
        with self._db() as db:
            chunk = db.execute('SELECT * FROM chunks WHERE id=?', (ref,)).fetchone()
            if chunk:
                row = revision_row(db, chunk['revision'])
                if not db.execute('SELECT 1 FROM releases WHERE revision=?', (row['revision'],)).fetchone():
                    raise ValueError('Unreleased citation')
                if not self.intact(db, row):
                    raise RagError('Citation integrity failure')
                return citation(row, chunk)
            row = db.execute(
                "SELECT * FROM documents WHERE document_id||'@'||version||'#1'=? AND status='approved'",
                (ref,),
            ).fetchone()
            if not row:
                raise ValueError('Unknown citation')
            return dict(
                id=ref,
                document_id=row['document_id'],
                version=str(row['version']),
                text=row['title'] + '\n' + row['body'],
                source=row['source'],
                fixture=bool(row['fixture']),
            )

    def valid(self, db, excerpts, context, *, endpoint=None, require_permission=False,
              include_fixture=False, legacy=False, exclude_incident_id=None):
        excerpts = list(excerpts)
        keys = {item['id'].rpartition('#')[0] for item in excerpts}
        eligible, _ = self._eligible(db, context, include_fixture, exclude_incident_id, revisions=keys)
        for item in excerpts:
            key, _, section = item['id'].rpartition('#')
            if key not in eligible:
                return False
            row, _ = eligible[key]
            if legacy and section == '1':
                # Pre-section sessions pinned the entire approved document. Verify
                # it against the migrated, sealed revision without re-sending it.
                if json.loads(row['extraction'])['format'] != 'legacy':
                    return False
                original = db.execute(
                    "SELECT body FROM documents WHERE document_id=? AND version=? AND status='approved'",
                    (row['document_id'], row['version']),
                ).fetchone()
                if not original:
                    return False
                meta = details(row)
                expected = dict(id=key + '#1', document_id=row['document_id'], version=str(row['version']),
                                text=meta['title'] + '\n' + original['body'], fixture=meta['fixture'],
                                source=meta['source'])
            else:
                chunk = db.execute('SELECT * FROM chunks WHERE id=? AND revision=?', (item['id'], key)).fetchone()
                if not chunk:
                    return False
                expected = citation(row, chunk)
                if legacy:
                    expected = {k: expected[k] for k in ('id', 'document_id', 'version', 'text', 'source', 'fixture')}
            if legacy and 'source' not in item:
                expected.pop('source')
            if item != expected:
                return False
            if require_permission and not self.permitted(db, row, 'model', endpoint):
                return False
        return bool(excerpts)

    def rebuild(self):
        with self._db(write=True) as db:
            db.execute('DELETE FROM knowledge_fts')
            count = 0
            for row in db.execute(
                'SELECT c.rowid,c.*,r.metadata,r.attestation FROM chunks c JOIN revisions r USING(revision)'
            ):
                write_index(db, row['rowid'], details(row), row['section'], row['text'])
                count += 1
            return count

    def _generation(self, db):
        entries = []
        endpoint = getattr(self.embedder, 'base_url', None)
        for row in db.execute("SELECT * FROM revisions WHERE state='released' ORDER BY revision"):
            if (
                status(row) != 'released'
                or has_conflict(db, row['revision'])
                or not self.permitted(db, row, 'embedding', endpoint)
                or not self.intact(db, row)
            ):
                continue
            entries.extend(
                (c['id'], c['sha256'], c['text'])
                for c in db.execute(
                    'SELECT * FROM chunks WHERE revision=? ORDER BY position', (row['revision'],)
                )
            )
        seq = db.execute('SELECT max(seq) FROM review_events').fetchone()[0]
        return digest(canonical([seq, [e[:2] for e in entries]])), entries

    def index_vectors(self):
        """Recheck permission and corpus generation between batches and before publishing."""
        with self._db() as db:
            generation, entries = self._generation(db)
        if not entries:
            raise EmbeddingError('data_policy_denied')
        vectors = []
        for start in range(0, len(entries), 32):
            # Serialize each outbound batch with a permission change. No transaction
            # spans the entire rebuild, and publication still checks the generation.
            with self._db(write=True) as db:
                if generation != self._generation(db)[0]:
                    raise IndexNotReady('Permission or corpus changed during rebuild')
                batch = entries[start : start + 32]
                vectors.extend(unit_vectors(self.embedder, [c[2] for c in batch]))
        if any(len(v) != len(vectors[0]) for v in vectors):
            raise EmbeddingError('Inconsistent embedding dimensions')
        return self._publish_vectors(generation, entries, vectors)

    def _publish_vectors(self, generation, entries, vectors):
        with self._db(write=True) as db:
            if generation != self._generation(db)[0]:
                raise IndexNotReady('Permission or corpus changed during rebuild')
            db.execute('DELETE FROM chunk_vectors WHERE profile=?', (self.profile,))
            db.execute(
                'INSERT OR REPLACE INTO index_generations VALUES(?,?,?)',
                (self.profile, generation, utc_now()),
            )
            db.executemany(
                'INSERT INTO chunk_vectors VALUES(?,?,?)',
                [(self.profile, c[0], canonical(v)) for c, v in zip(entries, vectors)],
            )
        return len(entries)

    def vector_candidates(self, vector, context):
        """Rank a precomputed query. Never transmit incident queries to an embedding service."""
        with self._db() as db:
            generation, entries = self._generation(db)
            indexed = db.execute(
                'SELECT generation FROM index_generations WHERE profile=?', (self.profile,)
            ).fetchone()
            if not indexed or indexed[0] != generation:
                raise IndexNotReady('Vector generation unavailable')
            eligible, _ = self._eligible(db, context)
            rows = db.execute(
                'SELECT c.*,v.vector FROM chunk_vectors v JOIN chunks c USING(id) WHERE profile=?',
                (self.profile,),
            ).fetchall()
            if {r['id'] for r in rows} != {e[0] for e in entries}:
                raise IndexNotReady('Incomplete vector index')
            ranked = []
            for row in rows:
                if row['revision'] not in eligible:
                    continue
                other = json.loads(row['vector'])
                if len(other) != len(vector):
                    raise IndexNotReady('Embedding dimensions changed')
                score = math.fsum(a * b for a, b in zip(vector, other))
                if score >= self.min_similarity:
                    ranked.append((score, citation(eligible[row['revision']][0], row)))
            return [x[1] for x in sorted(ranked, key=lambda x: (-x[0], x[1]['id']))]


def readiness(path, profile=None):
    """Content-free, nonmigrating diagnostics for CLI and startup."""
    result = dict(
        inventory(path),
        ready=False,
        lifecycle={},
        integrity_failures=0,
        lexical_synchronized=False,
        vector_synchronized=False,
        guidance=0,
        conflicts=0,
    )
    if result['version'] != 2:
        return result
    reader = Retrieval()
    reader.path = Path(path).resolve()
    with closing(sqlite3.connect(reader.path.as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        states = Counter()
        indexed = 0
        for row in db.execute('SELECT * FROM revisions'):
            states[status(row)] += 1
            if not reader.intact(db, row):
                result['integrity_failures'] += 1
            elif status(row) == 'released' and not has_conflict(db, row['revision']):
                indexed += 1
                meta = details(row)
                result['guidance'] += int(not meta['fixture'] and role(meta['category']) == 'guidance')
        result['lifecycle'] = dict(states)
        result['conflicts'] = db.execute(
            'SELECT count(*) FROM knowledge_conflicts WHERE resolved IS NULL'
        ).fetchone()[0]
        result['lexical_synchronized'] = synchronized(db, verify_terms=True)
        result['ready'] = bool(
            indexed and result['lexical_synchronized'] and not result['integrity_failures']
        )
        if profile:
            reader.embedder, reader.trusted = profile
            vector = db.execute(
                'SELECT generation FROM index_generations WHERE profile=?', (reader.embedder.profile,)
            ).fetchone()
            if vector:
                generation, entries = reader._generation(db)
                ids = db.execute('SELECT id FROM chunk_vectors WHERE profile=?', (reader.embedder.profile,))
                result['vector_synchronized'] = vector[0] == generation and {r[0] for r in ids} == {
                    e[0] for e in entries
                }
    return result
