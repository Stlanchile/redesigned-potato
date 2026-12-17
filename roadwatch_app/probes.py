"""Passive checks. Only the listener's single probe worker touches these files."""
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

OPERATIONS = 'sessions events turns messages orders reports actions'
EVIDENCE = 'evidence evidence_events evidence_followups evidence_spatial_v1 sensor_batches_v1 sensor_observations_v1'
KNOWLEDGE = ('knowledge_migrations documents revisions chunks knowledge_fts review_events '
             'releases knowledge_conflicts transmission_permissions lesson_origins')


@contextmanager
def reader(path, deadline, *, checkpoint=False):
    if time.monotonic() >= deadline:
        raise TimeoutError
    uri = path.absolute().as_uri() + '?mode=ro'
    # A raw open/close here would drop the process's POSIX SQLite locks.
    # Only LangGraph enables WAL. A cold checkpoint must not create sidecars.
    wal, shm = (Path(str(path) + suffix) for suffix in ('-wal', '-shm'))
    active = wal.exists()
    cold = checkpoint and not active
    if cold:
        original = path.stat()
        uri += '&immutable=1'
    elif active and not shm.exists():
        raise OSError
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    with closing(sqlite3.connect(uri, uri=True, timeout=min(.010, remaining))) as db:
        db.set_progress_handler(lambda: time.monotonic() >= deadline, 100)
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        yield db
    if cold:
        current = path.stat()
        if (wal.exists() or current.st_ino != original.st_ino
                or current.st_mtime_ns != original.st_mtime_ns or current.st_size != original.st_size):
            raise TimeoutError


def tables(db, names):
    return all(db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
                          (name,)).fetchone() for name in names.split())


def knowledge(path, deadline):
    with reader(path, deadline) as db:
        if not tables(db, KNOWLEDGE) or db.execute(
                'SELECT max(version) FROM knowledge_migrations').fetchone() != (2,):
            return 'KNOWLEDGE_UNINITIALIZED'
        sql, = db.execute("SELECT sql FROM sqlite_schema WHERE name='knowledge_fts'").fetchone()
        if 'using fts5' not in sql.lower():
            return 'KNOWLEDGE_UNINITIALIZED'
        db.execute('SELECT heading, content FROM knowledge_fts LIMIT 0')
        if not db.execute('SELECT revision FROM revisions LIMIT 1').fetchone():
            return 'NO_REVISIONS'
        return 'SCHEMA_READABLE'


class Storage:
    def __init__(self, server):
        self.server = server
        self.seen = server.evidence.database.exists()
        self.knowledge_seen = Path(server.settings['rag.db_path']).exists()

    def local(self, deadline):
        runtime, evidence = self.server.swarm, self.server.evidence
        if evidence.database.exists():
            self.seen = True
        if not runtime or runtime.closed:
            return 'NOT_CHECKED'
        with reader(runtime.path, deadline) as db:
            if not tables(db, OPERATIONS):
                return 'STORAGE_UNAVAILABLE'
            sessions = db.execute('SELECT id FROM sessions LIMIT 1').fetchone()
        # Accessing this attribute verifies the owned connection is still open.
        _ = runtime.conn.in_transaction
        with reader(runtime.path.with_name('checkpoints.sqlite3'), deadline, checkpoint=True) as db:
            db.execute('SELECT name FROM sqlite_schema LIMIT 1').fetchone()
            if (sessions or runtime.conn.total_changes) and not tables(db, 'checkpoints writes'):
                return 'STORAGE_UNAVAILABLE'
        if not evidence.database.exists():
            if sessions or self.seen or evidence._initialized:
                return 'STORAGE_UNAVAILABLE'
            return 'EVIDENCE_UNINITIALIZED'
        self.seen = True
        with reader(evidence.database, deadline) as db:
            if not tables(db, EVIDENCE):
                return 'STORAGE_UNAVAILABLE'
            db.execute('SELECT evidence_id FROM evidence LIMIT 1').fetchone()
        return 'LOCAL_READ_OK'

    def corpus(self, deadline):
        path = Path(self.server.settings['rag.db_path'])
        if path.exists():
            self.knowledge_seen = True
        else:
            return 'STORAGE_UNAVAILABLE' if self.knowledge_seen else 'KNOWLEDGE_UNINITIALIZED'
        return knowledge(path, deadline)

    def check(self, deadline):
        results = []
        for probe in (self.local, self.corpus):
            try:
                results.append(probe(deadline))
            except TimeoutError:
                results.append('CHECK_TIMEOUT')
            except (sqlite3.Error, OSError) as exc:
                code = getattr(exc, 'sqlite_errorcode', 0) & 255
                busy = code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED, sqlite3.SQLITE_INTERRUPT)
                results.append('CHECK_TIMEOUT' if busy else 'STORAGE_UNAVAILABLE')
        return results
