"""Revision intake, audited lifecycle and exact, non-ranking citation resolution."""

import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from itertools import islice
from pathlib import Path
from tempfile import NamedTemporaryFile

from roadwatch_time import utc_now

from .embeddings import RagError
from .extraction import (
    GUIDANCE,
    MAX_TEXT,
    OPTIONAL,
    canonical,
    check_scope,
    clean,
    digest,
    extract,
    metadata,
    parse_json,
    split,
    terms,
)


class UnknownRevision(ValueError):
    """A well-formed revision ID has no stored entry."""


class ReviewConflict(RagError):
    """The requested transition is incompatible with the recorded revision."""


MAX_SECTIONS = 10_000


def unsupported_documents(db):
    issues = []
    for doc, version, body in db.execute(
        "SELECT document_id,version,body FROM documents WHERE status='approved' ORDER BY document_id,version"
    ):
        if not isinstance(body, str) or not body.strip():
            reason = 'invalid_body'
        elif next(islice(split(body), MAX_SECTIONS, None), None) is not None:
            reason = 'too_many_sections'
        else:
            continue
        issues.append(dict(document_id=doc, version=version, reason=reason))
    return issues


def inventory(path, *, preflight=False):
    """Read-only preflight also works before migration, and never creates the database."""
    path = Path(path).resolve()
    if not path.is_file():
        result = dict(version=0, documents=0, embeddings=0, legacy_engineering=0)
        if preflight:
            result['unsupported_documents'] = []
        return result
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}

        def count(table):
            return db.execute(f'SELECT count(*) FROM {table}').fetchone()[0] if table in tables else 0

        version = (
            db.execute('SELECT max(version) FROM knowledge_migrations').fetchone()[0]
            if 'knowledge_migrations' in tables
            else 1
        )
        legacy = 0
        if 'documents' in tables:
            source = (
                'documents JOIN revisions USING(document_id,version) '
                "WHERE json_extract(extraction,'$.format')='legacy' AND "
                if version == 2
                else 'documents WHERE '
            )
            legacy = db.execute(
                f'SELECT count(*) FROM {source}fixture=0 AND work_order_id IS NULL'
            ).fetchone()[0]
        result = dict(
            version=version or 1,
            documents=count('documents'),
            embeddings=count('embeddings'),
            legacy_engineering=legacy,
        )
        if preflight:
            result['unsupported_documents'] = (
                unsupported_documents(db) if version != 2 and 'documents' in tables else []
            )
        return result


def status(row, today=None):
    if row['state'] != 'released':
        return row['state']
    today = today or datetime.now(timezone.utc).date().isoformat()
    meta = json.loads(row['metadata'])
    if meta.get('effective_until') and meta['effective_until'] < today:
        return 'expired'
    if meta.get('effective_from') and meta['effective_from'] > today:
        return 'scheduled'
    return 'released'


def details(row):
    return json.loads(row['metadata']) | json.loads(row['attestation'] or '{}')


def role(category):
    return 'guidance' if category in GUIDANCE else 'context' if category == 'asset' else 'precedent'


def revision_hash(meta, body, sha, info):
    return digest(canonical([meta, digest(body), sha, info]))


def seal(row):
    """Intake identity stays immutable. Effective authority is sealed at verification."""
    if row['attestation'] in (None, '{}'):
        return row['digest']
    return digest(canonical([row['digest'], json.loads(row['attestation'])]))


def event(db, row, action, actor, reason):
    return db.execute(
        'INSERT INTO review_events(revision,digest,action,actor,at,reason) VALUES(?,?,?,?,?,?)',
        (row['revision'], seal(row), action, clean(actor, 100), utc_now(), clean(reason, 500)),
    ).lastrowid


def revision_row(db, key):
    row = db.execute('SELECT * FROM revisions WHERE revision=?', (key,)).fetchone()
    if not row:
        raise UnknownRevision('Unknown revision')
    return row


def has_conflict(db, key):
    return bool(
        db.execute(
            'SELECT 1 FROM knowledge_conflicts WHERE resolved IS NULL AND (revision=? OR other=?)', (key, key)
        ).fetchone()
    )


def describe(db, row):
    meta = details(row)
    return dict(
        **meta,
        revision=row['revision'],
        digest=seal(row),
        source_sha256=row['source_sha256'],
        extraction=json.loads(row['extraction']),
        status=status(row),
        role=role(meta['category']),
        conflict=has_conflict(db, row['revision']),
    )


def index_terms(meta, section, text):
    assets = (meta['scope'] or {}).get('asset_ids', [])
    return terms(' '.join([meta['title'], section, *assets])), terms(text)


def write_index(db, rowid, meta, section, text):
    db.execute(
        'INSERT INTO knowledge_fts(rowid,heading,content) VALUES(?,?,?)',
        (rowid, *index_terms(meta, section, text)),
    )


class Governance:
    @property
    def originals(self):
        return self.path.with_name(self.path.name + '.originals')

    def _retain(self, raw, sha):
        root = self.originals
        root.mkdir(mode=0o700, exist_ok=True)
        if root.is_symlink() or root.stat().st_mode & 0o077:
            raise ValueError('Originals directory must be private')
        target = root / sha
        if not target.exists():
            with NamedTemporaryFile(dir=root) as file:
                file.write(raw)
                file.flush()
                os.fsync(file.fileno())
                os.link(file.name, target)
        if target.is_symlink() or target.stat().st_mode & 0o077 or digest(target.read_bytes()) != sha:
            raise ReviewConflict('Original integrity check failed')

    def _register(self, db, meta, body, raw, info, actor, state, *, existing=False, action='import'):
        doc, version = meta['document_id'], meta['version']
        key = f'{doc}@{version}'
        sha = digest(raw)
        fingerprint = revision_hash(meta, body, sha, info)
        current = db.execute('SELECT * FROM revisions WHERE revision=?', (key,)).fetchone()
        if current:
            if current['digest'] != fingerprint or not self.intact(db, current):
                raise ReviewConflict('Changed content requires a new revision')
            return key
        clean(actor, 100)
        if not existing:
            db.execute(
                'INSERT INTO documents(document_id,version,category,title,body,source,fixture,status) '
                "VALUES(?,?,?,?,?,?,?,'pending_review')",
                (doc, version, meta['category'], meta['title'], body, meta['source'], int(meta['fixture'])),
            )
        db.execute(
            'INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?,NULL)',
            (key, doc, version, canonical(meta), fingerprint, sha, canonical(info), state),
        )
        chunks = split(body, info['format'] == 'pdf')
        for i, chunk in enumerate(chunks, 1):
            if i > MAX_SECTIONS:
                raise ValueError('Too many sections')
            suffix = f's{i}'
            rowid = db.execute(
                'INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?,?)', (key + '#' + suffix, key, i, *chunk)
            ).lastrowid
            write_index(db, rowid, meta, chunk[0], chunk[4])
        if meta['retain']:
            self._retain(raw, sha)
        row = revision_row(db, key)
        seq = event(db, row, action, actor, state)
        if state == 'released':
            db.execute('INSERT INTO releases VALUES(?,?,NULL)', (key, seq))
        return key

    def _register_existing(self, db, row, action='migrate'):
        is_lesson = row['work_order_id'] is not None
        demo = bool(row['fixture'])
        category = {'guide': 'sop', 'plan': 'emergency'}.get(row['category'], row['category'])
        automatic = is_lesson or demo and not row['document_id'].startswith('ENG-')
        meta = {k: None for k in OPTIONAL}
        meta.update(
            {k: row[k] for k in ('document_id', 'version', 'title', 'source')},
            retain=False,
            fixture=demo,
            category='experience' if is_lesson else category,
        )
        if automatic:
            meta.update(authority='审核经验' if is_lesson else '演示资料', scope={'all': True})
        state = 'released' if automatic else 'draft'
        actor = row['reviewed_by'] or action
        if action == 'migrate':
            try:
                clean(actor, 100)
            except ValueError:
                # Keep the historical identity verbatim in documents.
                actor = action
        self._register(
            db,
            meta,
            row['body'],
            row['body'].encode(),
            dict(format='legacy', method='sqlite', incomplete_pages=[]),
            actor,
            state,
            existing=True,
            action=action,
        )

    def _migrate(self, db):
        if db.execute('SELECT 1 FROM knowledge_migrations WHERE version=2').fetchone():
            return
        if unsupported_documents(db):
            raise RagError('Unsupported legacy documents. Run migrate --dry-run.')
        for row in db.execute("SELECT * FROM documents WHERE status='approved' ORDER BY version"):
            self._register_existing(db, row)
        db.execute(
            "UPDATE revisions SET state='superseded' WHERE state='released' AND version < "
            '(SELECT max(version) FROM revisions newer WHERE newer.document_id=revisions.document_id)'
        )
        db.execute('INSERT INTO knowledge_migrations VALUES(2,?)', (utc_now(),))

    def intake(self, file, supplied, actor):
        meta, body, raw, info = extract(file, supplied)
        with self._db(write=True) as db:
            return self._register(
                db, meta, body, raw, info, actor, 'incomplete' if info['incomplete_pages'] else 'draft'
            )

    def import_reviewed(self, document, reviewer):
        """Compatibility intake only. The supplied name identifies the importer."""
        return self.import_legacy_json(canonical(document).encode(), reviewer)

    def import_legacy_json(self, raw, reviewer):
        document = parse_json(raw.decode('utf-8-sig'))
        if not isinstance(document, dict) or not isinstance(document.get('body'), str):
            raise ValueError('Expected a versioned engineering document')
        body = document['body']
        if not body.strip() or len(body) > MAX_TEXT or any(ord(c) < 32 and c not in '\t\n\f\r' for c in body):
            raise ValueError('Invalid document body')
        meta = {k: v for k, v in document.items() if k != 'body'}
        if meta.get('category') in ('guide', 'plan'):
            meta['category'] = {'guide': 'sop', 'plan': 'emergency'}[meta['category']]
        meta = metadata(meta)
        incomplete = [1] if '\ufffd' in body else []
        with self._db(write=True) as db:
            self._register(
                db,
                meta,
                body,
                raw,
                dict(format='json', method='compatibility', incomplete_pages=incomplete),
                reviewer,
                'incomplete' if incomplete else 'draft',
            )
        return meta['document_id'], meta['version']

    def intact(self, db, row):
        try:
            sha = row['source_sha256']
            info, meta = json.loads(row['extraction']), json.loads(row['metadata'])
            body = db.execute(
                'SELECT body FROM documents WHERE document_id=? AND version=?',
                (row['document_id'], row['version']),
            ).fetchone()[0]
            if revision_hash(meta, body, sha, info) != row['digest']:
                return False
            if (
                row['attestation'] is not None
                and not db.execute(
                    "SELECT 1 FROM review_events WHERE revision=? AND action='verify' AND digest=?",
                    (row['revision'], seal(row)),
                ).fetchone()
            ):
                return False
            if meta['retain']:
                path = self.originals / sha
                if (
                    path.is_symlink()
                    or self.originals.is_symlink()
                    or (path.stat().st_mode | self.originals.stat().st_mode) & 0o077
                    or digest(path.read_bytes()) != sha
                ):
                    return False
            chunks = db.execute(
                'SELECT id,position,section,page,start_offset,end_offset,text,sha256 FROM chunks '
                'WHERE revision=? ORDER BY position',
                (row['revision'],),
            )
            expected = split(body, info['format'] == 'pdf')
            for i, part in enumerate(expected, 1):
                chunk = chunks.fetchone()
                if not chunk or tuple(chunk) != (f'{row["revision"]}#s{i}', i, *part):
                    return False
            return chunks.fetchone() is None
        except (ValueError, OSError, KeyError, TypeError):
            return False

    def transition(
        self,
        key,
        action,
        actor,
        reason,
        *,
        expected=None,
        other=None,
        attestation=None,
        purpose=None,
        endpoint=None,
    ):
        conflict = False
        with self._db(write=True) as db:
            row = revision_row(db, key)
            state = row['state']
            if expected is not None and expected != seal(row):
                raise ReviewConflict('Revision digest changed')
            steps = {
                'submit': ('draft', 'pending_review'),
                'approve': ('pending_review', 'approved'),
                'reject': ('pending_review', 'rejected'),
                'verify': ('approved', 'verified'),
                'release': ('verified', 'released'),
                'withdraw': ('released', 'withdrawn'),
            }
            if action in steps:
                before, after = steps[action]
                if state != before:
                    raise ReviewConflict('Invalid lifecycle transition')
                if action not in ('withdraw', 'reject') and not self.intact(db, row):
                    raise ReviewConflict('Revision integrity failure')
                if action == 'verify':
                    meta = details(row)
                    extra = attestation or {}
                    if (
                        not isinstance(extra, dict)
                        or extra.keys() - {'scope', 'authority', 'category'}
                        or any(
                            meta.get(k) is not None
                            and not (k == 'category' and meta[k] not in (*GUIDANCE, 'asset', 'case'))
                            for k in extra
                        )
                    ):
                        raise ValueError('Only attest unknown applicability, authority or legacy category')
                    meta.update(extra)
                    clean(meta['authority'])
                    check_scope(meta['scope'])
                    if not meta['scope'] or meta['category'] not in (*GUIDANCE, 'asset', 'case'):
                        raise ValueError('Confirm professional category, authority and applicability')
                    db.execute('UPDATE revisions SET attestation=? WHERE revision=?', (canonical(extra), key))
                    row = revision_row(db, key)
                    if 'scope' in extra:
                        for chunk in db.execute('SELECT rowid,* FROM chunks WHERE revision=?', (key,)):
                            db.execute('DELETE FROM knowledge_fts WHERE rowid=?', (chunk['rowid'],))
                            write_index(db, chunk['rowid'], meta, chunk['section'], chunk['text'])
                if action == 'release':
                    if has_conflict(db, key):
                        raise ReviewConflict('Resolve conflicting guidance first')
                    prior = db.execute(
                        "SELECT * FROM revisions WHERE document_id=? AND state='released'",
                        (row['document_id'],),
                    ).fetchone()
                    if prior and status(dict(row, state='released')) != 'released':
                        raise ReviewConflict('Replacement must be effective on the release date')
                    if prior and not other:
                        other = prior['revision']
                        self._conflict(db, row, other, actor, reason)
                        conflict = True
                    elif other:
                        if (
                            not prior
                            or prior['revision'] != other
                            or has_conflict(db, other)
                            or prior['version'] >= row['version']
                        ):
                            raise ReviewConflict('Supersession must identify the older released revision')
                        event(db, prior, 'supersede', actor, reason)
                        db.execute("UPDATE revisions SET state='superseded' WHERE revision=?", (other,))
                if not conflict:
                    seq = event(db, row, action, actor, reason)
                    db.execute('UPDATE revisions SET state=? WHERE revision=?', (after, key))
                    if action == 'release':
                        db.execute('INSERT INTO releases VALUES(?,?,?)', (key, seq, other))
            elif action == 'conflict':
                self._conflict(db, row, other, actor, reason)
            elif action == 'resolve':
                seq = event(db, row, action, actor, reason)
                if not db.execute(
                    'UPDATE knowledge_conflicts SET resolved=? WHERE revision=? AND other=? '
                    'AND resolved IS NULL',
                    (seq, *sorted([key, clean(other)])),
                ).rowcount:
                    raise ReviewConflict('No open conflict for this pair')
            elif action in ('permit', 'revoke'):
                if purpose not in ('model', 'embedding'):
                    raise ValueError('Choose model or embedding')
                if action == 'permit' and (not endpoint or endpoint != self.trusted.get(purpose)):
                    raise ValueError('A matching configured trusted endpoint is required')
                seq = event(db, row, action + '_' + purpose, actor, reason)
                db.execute(
                    'DELETE FROM transmission_permissions WHERE revision=? AND purpose=?', (key, purpose)
                )
                if action == 'permit':
                    db.execute(
                        'INSERT INTO transmission_permissions VALUES(?,?,?,?,?)',
                        (key, purpose, digest(endpoint), seal(row), seq),
                    )
            else:
                raise ValueError('Unknown decision')
            result = describe(db, revision_row(db, key))
        if conflict:
            raise ReviewConflict(
                'Competing revision recorded. Resolve the conflict and explicitly supersede.'
            )
        return result

    @staticmethod
    def _conflict(db, row, other, actor, reason):
        key = row['revision']
        revision_row(db, other)
        if other == key:
            raise ValueError('Choose two different revisions')
        seq = event(db, row, 'conflict', actor, reason)
        if not db.execute(
            'INSERT OR IGNORE INTO knowledge_conflicts(revision,other,opened) VALUES(?,?,?)',
            (*sorted([key, other]), seq),
        ).rowcount:
            raise ReviewConflict('Conflict already reported')

    def permitted(self, db, row, purpose, endpoint):
        return bool(
            endpoint
            and endpoint == self.trusted.get(purpose)
            and db.execute(
                'SELECT 1 FROM transmission_permissions WHERE revision=? AND purpose=? AND endpoint=? AND digest=?',
                (row['revision'], purpose, digest(endpoint), seal(row)),
            ).fetchone()
        )

    def documents(self, after=''):
        with self._db() as db:
            rows = db.execute(
                "SELECT * FROM revisions WHERE document_id LIKE 'ENG-%' AND revision>? "
                'ORDER BY revision LIMIT 26',
                (after,),
            ).fetchall()
            return dict(
                documents=[describe(db, r) for r in rows[:25]],
                next_cursor=rows[24]['revision'] if len(rows) > 25 else None,
            )

    def inspect(self, key, offset=0):
        if type(offset) != int or not 0 <= offset <= 10000:
            raise ValueError('Invalid page offset')
        with self._db() as db:
            row = revision_row(db, key)
            items = db.execute(
                'SELECT * FROM chunks WHERE revision=? ORDER BY position LIMIT 11 OFFSET ?', (key, offset)
            ).fetchall()
            history = db.execute(
                'SELECT revision,digest,action,actor,at,reason FROM review_events WHERE revision IN '
                '(SELECT revision FROM revisions WHERE document_id=?) ORDER BY seq DESC LIMIT 100',
                (row['document_id'],),
            )
            conflicts = db.execute(
                'SELECT revision,other FROM knowledge_conflicts WHERE resolved IS NULL AND '
                '(revision=? OR other=?) LIMIT 100',
                (key, key),
            )
            return dict(
                **describe(db, row),
                intact=self.intact(db, row),
                history=list(map(dict, history)),
                conflicts=list(map(dict, conflicts)),
                chunks=list(map(dict, items[:10])),
                next_offset=offset + 10 if len(items) > 10 else None,
            )
