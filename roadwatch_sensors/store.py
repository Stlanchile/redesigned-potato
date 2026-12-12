"""Append-only sensor snapshots in the existing evidence store."""
from dataclasses import asdict
import sqlite3

from roadwatch_spatial.dataset import binding_for
from .contracts import canonical, parse, require

UNAVAILABLE = (ValueError, KeyError, OSError, sqlite3.Error, TypeError)


def declarations(batch):
    return canonical([asdict(source) for source in batch.sources])


def verify(db, row, record):
    """Re-derive every indexed row from the original bytes before trusting the snapshot."""
    require(row is not None and record['source_type'] == 'mock_robot')
    batch = parse(row['original'])
    require(batch.digest == row['digest'] and batch.revision == row['revision']
            and batch.batch_id == row['batch_id'] and row['event_id'] == record['event_id']
            and batch.binding == binding_for(record) and row['sources'] == declarations(batch))
    rows = db.execute('SELECT * FROM sensor_observations_v1 WHERE digest=? ORDER BY observation_id',
                      (batch.digest,))
    for item in batch.readings:
        require(tuple(next(rows, ())) == item.row(batch.digest))
    require(next(rows, None) is None)
    return batch


class SensorStore:
    def __init__(self, evidence):
        self.evidence = evidence

    def import_bytes(self, raw):
        batch = parse(raw)
        event = batch.binding['event_id']
        record = self.evidence.incident_record(event)
        require(record and record['source_type'] == 'mock_robot' and binding_for(record) == batch.binding,
                'batch does not match a mock incident')
        self.evidence.read_image(record['evidence_id'])
        with self.evidence._db(write=True) as db:
            existing = db.execute('SELECT * FROM sensor_batches_v1 WHERE digest=?', (batch.digest,)).fetchone()
            if existing:
                verify(db, existing, record)
                return batch.digest, False
            try:
                db.execute('INSERT INTO sensor_batches_v1 VALUES (?,?,?,?,?,?)',
                           (batch.digest, event, batch.batch_id, batch.revision, raw, declarations(batch)))
                db.executemany('INSERT INTO sensor_observations_v1 VALUES (?,?,?,?,?,?,?)',
                               (item.row(batch.digest) for item in batch.readings))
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
                        return verify(db, row, record).pin(record)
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
                row = db.execute('SELECT * FROM sensor_batches_v1 WHERE digest=?', (pin['digest'],)).fetchone()
                batch = verify(db, row, record)
                if batch.pin(record) == pin:
                    return batch
        except UNAVAILABLE:
            pass
        return None
