"""Append-only sensor snapshots in the existing evidence store."""
from dataclasses import asdict, replace
from functools import lru_cache
import sqlite3

from roadwatch_spatial.dataset import binding_for
from .contracts import canonical, parse, require

UNAVAILABLE = (ValueError, KeyError, OSError, sqlite3.Error, TypeError)


def declarations(batch):
    return canonical([asdict(source) for source in batch.sources])


def prepare(raw):
    batch = parse(raw)
    return batch, tuple(item.row(batch.digest) for item in batch.readings)


def verify(db, row, record, *, derive=prepare):
    """Always compare the current binding, source declarations and entire SQLite index."""
    require(row is not None and record['source_type'] == 'mock_robot')
    batch, expected = derive(row['original'])
    require(batch.digest == row['digest'] and batch.revision == row['revision']
            and batch.batch_id == row['batch_id'] and row['event_id'] == record['event_id']
            and batch.binding == binding_for(record) and row['sources'] == declarations(batch))
    rows = db.execute('SELECT * FROM sensor_observations_v1 WHERE digest=? ORDER BY observation_id',
                      (batch.digest,))
    for item in expected:
        require(tuple(next(rows, ())) == item)
    require(next(rows, None) is None)
    return replace(batch, binding=batch.binding.copy())


class SensorStore:
    def __init__(self, evidence):
        self.evidence = evidence
        # Cache only pure derivations, keyed by the exact bytes read on each
        # access. A stale digest column cannot conceal a changed original.
        self._derive = lru_cache(maxsize=1)(prepare)

    def import_bytes(self, raw):
        require(isinstance(raw, bytes), 'invalid batch size')
        batch, expected = self._derive(raw)
        event = batch.binding['event_id']
        record = self.evidence.incident_record(event)
        require(record and record['source_type'] == 'mock_robot' and binding_for(record) == batch.binding,
                'batch does not match a mock incident')
        self.evidence.read_image(record['evidence_id'])
        with self.evidence._db(write=True) as db:
            from roadwatch_missions.linkage import register
            register(self.evidence, db, record, batch)
            existing = db.execute('SELECT * FROM sensor_batches_v1 WHERE digest=?', (batch.digest,)).fetchone()
            if existing:
                verify(db, existing, record, derive=self._derive)
                return batch.digest, False
            try:
                db.execute('INSERT INTO sensor_batches_v1 VALUES (?,?,?,?,?,?)',
                           (batch.digest, event, batch.batch_id, batch.revision, raw, declarations(batch)))
                db.executemany('INSERT INTO sensor_observations_v1 VALUES (?,?,?,?,?,?,?)', expected)
            except sqlite3.IntegrityError:
                raise ValueError('immutable batch identity conflict') from None
            # Revisions may repeat unchanged readings. Neither ID may be reassigned.
            for match in ('old.observation_id=new.observation_id',
                          'old.source_id=new.source_id AND old.native_id=new.native_id'):
                conflict = db.execute(f"""
                    SELECT 1 FROM sensor_batches_v1 b
                    JOIN sensor_observations_v1 old ON old.digest=b.digest
                    JOIN sensor_observations_v1 new ON {match}
                    WHERE b.event_id=? AND b.digest<>? AND new.digest=? AND old.normalized<>new.normalized
                    LIMIT 1
                """, (event, batch.digest, batch.digest)).fetchone()
                require(not conflict, 'immutable observation identity conflict')
        return batch.digest, True

    def pin(self, record):
        if record['source_type'] != 'mock_robot':
            return None
        try:
            with self.evidence._db() as db:
                if db is None:
                    return None
                rows = db.execute('SELECT * FROM sensor_batches_v1 WHERE event_id=? ORDER BY revision DESC',
                                  (record['event_id'],))
                for row in rows:
                    try:
                        return verify(db, row, record, derive=self._derive).pin(record)
                    except ValueError:
                        continue
        except UNAVAILABLE:
            return None
        return None

    def resolve(self, state):
        pin = state.get('sensor_pin')
        if not pin or not state['fixture']:
            return None
        try:
            record = self.evidence.incident_record(state['incident_id'])
            if (not record or record['evidence_id'] != state['evidence_id']
                    or record['robot_id'] != state['robot_id']
                    or record['inspection_point_id'] != state['location']):
                return None
            with self.evidence._db() as db:
                db.execute('BEGIN')
                row = db.execute('SELECT * FROM sensor_batches_v1 WHERE digest=?', (pin['digest'],)).fetchone()
                batch = verify(db, row, record, derive=self._derive)
                if batch.pin(record) == pin:
                    return batch
        except UNAVAILABLE:
            pass
        return None
