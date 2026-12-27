"""Isolated scalar history. Each channel has its own acquisition clock and gaps."""
from contextlib import closing, contextmanager, nullcontext
from datetime import timedelta
import fcntl
import json
from pathlib import Path
import sqlite3
from threading import Lock

from .alerts import observe
from .snapshot import RGB, UNITS, age, utc

SCHEMA = Path(__file__).with_name('schema.sql').read_text()


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'), sort_keys=True)


def identity(row):
    return tuple(row[k] for k in ('quality', 'value', 'module_status', 'reported_unit', 'hint'))


class Store:
    def __init__(self, path, source, settings):
        self.path, self.source = path, source
        self.retention = settings['telemetry.retention_days']
        self.scope = encode([source[k] for k in ('origin', 'source_id', 'generation')])
        # Registration is fixed for a source generation. Port/provider or
        # assignment changes must never rebind a previous reading to a mission.
        self.public_source = dict(source, mission_id=None, target_id=None)
        self.registration = encode(self.public_source)
        self.context = encode([settings['telemetry.provider'], settings['telemetry.local_port'],
                               source['mission_id'], source['target_id']])
        self.observer = None
        self.assignment = None
        self.archive = False
        self.writer = Lock()
        self.preview = {}
        self.interruption = None
        self.owner = None
        self.prune_at = None

    def open_archive(self):
        if not self.source['source_id'] or not self.path.is_file():
            return
        with closing(sqlite3.connect(self.path.as_uri() + '?mode=ro', uri=True, timeout=.25)) as db:
            found = db.execute('SELECT registration FROM sources WHERE scope=?', (self.scope,)).fetchone()
            self.archive = bool(found and found[0] == self.registration)

    def start(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.owner = self.path.with_suffix('.lock').open('a+b')
        try:
            fcntl.flock(self.owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with closing(sqlite3.connect(self.path, timeout=.25)) as db:
                db.executescript(SCHEMA)
                if self.observer:
                    self.observer.initialize(db)
                with db:
                    # A new assignment is not a new generation of sensor data.
                    db.execute('INSERT OR IGNORE INTO sources(scope,registration) VALUES (?,?)',
                               (self.scope, self.registration))
                    old, last = db.execute('SELECT registration,last_poll FROM sources WHERE scope=?',
                                           (self.scope,)).fetchone()
                    if old != self.registration:
                        raise ValueError('Telemetry source registration mismatch')
                    db.execute('INSERT OR IGNORE INTO assignments(scope,settings) VALUES (?,?)',
                               (self.scope, self.context))
                    assignment = db.execute('SELECT id FROM assignments WHERE scope=? AND settings=?',
                                            (self.scope, self.context)).fetchone()[0]
                    if last:
                        for key in UNITS:
                            db.execute("""INSERT OR IGNORE INTO gaps(scope,channel,started_at,reason)
                                          VALUES (?,?,?,'interrupted')""", (self.scope, key, last))
            self.assignment = assignment
        except BaseException:
            self.close()
            raise

    def close(self):
        with self.writer:
            self.assignment = None
            self.archive = False
            if self.owner:
                self.owner.close()

    @contextmanager
    def transaction(self, *, write=False):
        mode = 'rw' if write else 'ro'
        with self.writer if write else nullcontext():
            if self.assignment is None and (write or not self.archive):
                raise sqlite3.OperationalError('Telemetry store unavailable')
            with closing(sqlite3.connect(self.path.as_uri() + '?mode=' + mode, uri=True, timeout=.25)) as db:
                db.row_factory = sqlite3.Row
                db.execute('PRAGMA foreign_keys=ON')
                db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
                with db:
                    yield db

    def sample(self, db, row):
        channel, stamp = row['channel'], row['sampled_at']
        if not stamp:
            return row
        future = row['quality'] == 'clock_future'
        args = (self.scope, channel)
        head = db.execute('SELECT max(sampled_at) FROM samples WHERE scope=? AND channel=? AND future=0',
                          args).fetchone()[0]
        prior = db.execute('SELECT * FROM samples WHERE scope=? AND channel=? AND sampled_at=?',
                           (*args, stamp)).fetchone()
        late = not future and head and stamp < head
        if prior:
            saved = json.loads(prior['payload'])
            # A shorter configured window must survive another restart. Keep
            # the first payload unchanged for audit and pin verification.
            limit = prior['ttl_limit'] or saved['ttl_seconds']
            if row['ttl_seconds'] < limit:
                limit = row['ttl_seconds']
                db.execute('UPDATE samples SET ttl_limit=? WHERE id=?', (limit, prior['id']))
            saved['ttl_seconds'] = limit
            if prior['future']:
                return saved
            if future:
                return row
            if prior['conflict'] or identity(saved) != identity(row):
                db.execute('UPDATE samples SET conflict=1 WHERE id=?', (prior['id'],))
                return dict(saved, quality='conflict', value=None)
            row = saved  # Preserve the first receipt, even after a restart.
        else:
            db.execute("""INSERT INTO samples(scope,channel,sampled_at,assignment,payload,late,future,received_at)
                          VALUES (?,?,?,?,?,?,?,?)""",
                       (*args, stamp, self.assignment, encode(row), bool(late), future, row['received_at']))
        return dict(row, quality='out_of_order', value=None) if late else row

    def frame(self, key, row):
        # A single volatile frame clock per RGB channel. No frame or RGB history.
        stamp = row['sampled_at']
        if not stamp or row['quality'] == 'clock_future':
            return row
        head = self.preview.get(key)
        if head and stamp < head['sampled_at']:
            return dict(row, quality='out_of_order', fps=None)
        if head and stamp == head['sampled_at']:
            row = head if row['fps'] == head['fps'] else dict(head, quality='conflict', fps=None)
        self.preview[key] = row
        return row

    def gap(self, db, key, at, reason, stamp):
        args = self.scope, key
        old = db.execute('SELECT id,reason FROM gaps WHERE scope=? AND channel=? AND ended_at IS NULL',
                         args).fetchone()
        if old and old['reason'] == reason:
            return
        if old:
            db.execute('UPDATE gaps SET ended_at=? WHERE id=?', (at, old['id']))
        if reason:
            db.execute('INSERT INTO gaps(scope,channel,started_at,reason,sampled_at) VALUES (?,?,?,?,?)',
                       (*args, at, reason, stamp))

    def record(self, data, link, now, *, observation=None):
        at = utc(now)
        for key in RGB:
            data['channels'][key] = self.frame(key, data['channels'][key])
        with self.transaction(write=True) as db:
            if self.interruption:
                lost, empty = self.interruption
                for key in UNITS:
                    self.gap(db, key, utc(lost), 'storage_error', None)
                observe(db, self.scope, self.assignment, self.source, empty, 'storage_error', lost)
            for key in UNITS:
                row = data['channels'][key] = self.sample(db, data['channels'][key])
                freshness, _ = age(row, now)
                reason = link if link != 'connected' else row['quality'] if row['quality'] != 'ok' else (
                    'stale' if freshness == 'stale' else None)
                self.gap(db, key, at, reason, row['sampled_at'])
            source = self.source
            if self.observer and observation:
                source = self.observer.source_at(db, observation, data, now, link)
            if not observation or observation.get('outcome') not in (
                    'late', 'replayed', 'switch_pending', 'time_pending'):
                observe(db, self.scope, self.assignment, source, data, link, now)
            if self.observer and observation:
                self.observer.record(db, observation, data, link, now, self.interruption)
            db.execute('UPDATE sources SET last_poll=? WHERE scope=?', (at, self.scope))
            prune = self.prune_at is None or now >= self.prune_at
            if prune:
                self.prune(db, utc(now - timedelta(days=self.retention)))
        self.interruption = None
        if prune:
            self.prune_at = now + timedelta(hours=1)

    def prune(self, db, cutoff):
        # Keep one high-water mark per stream even after a prolonged outage.
        for key in UNITS:
            args = (self.scope, key)
            db.execute("""DELETE FROM samples WHERE scope=? AND channel=? AND future=0 AND sampled_at<?
                          AND sampled_at<(SELECT max(sampled_at) FROM samples WHERE scope=? AND channel=? AND future=0)
                          AND NOT EXISTS (SELECT 1 FROM pinned WHERE sample_id=samples.id)""",
                       (*args, cutoff, *args))
        db.execute('DELETE FROM samples WHERE scope=? AND future=1 AND received_at<?', (self.scope, cutoff))
        db.execute('DELETE FROM gaps WHERE scope=? AND ended_at<?', (self.scope, cutoff))
