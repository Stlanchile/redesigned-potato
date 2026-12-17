"""Registration and lookup within the original evidence transaction."""
from roadwatch_time import utc_now
from roadwatch_spatial.dataset import binding_for
from .store import binding, canonical


def scope(store, db, event):
    mission = binding(db, event)
    if not mission or mission['mode'] != 'exercise' or mission['target_id'] != 'P04-SENSOR':
        return None
    row = store._find(db, mission['evidence_id'])
    if (row['event_id'] != event or row['mission_id'] != mission['mission_id']
            or row['inspection_point_id'] != mission['target_id'] or row['source_type'] != 'mock_robot'
            or db.execute('SELECT 1 FROM mission_observations_v1 WHERE supersedes=?',
                          (mission['observation_id'],)).fetchone()):
        raise ValueError('任务观察失效')
    store._read_original(row)
    return dict(mission=mission, sha256=row['sha256'])


def register(store, db, record, batch):
    event = record['event_id']
    if record.get('managed') and record['inspection_point_id'] == 'P04-SENSOR':
        current = scope(store, db, event)
        row = store._record(store._find(db, record['evidence_id']))
        if not current or binding_for(row) != batch.binding or current['sha256'] != record['sha256']:
            raise ValueError('任务绑定失效')
        db.execute('INSERT OR IGNORE INTO mission_assessments_v1 VALUES (?,?,?,?,?)',
                   (event, batch.revision, batch.digest, canonical(current), utc_now()))


def linked(db, event):
    # Before v0.10.4 an export could exist without a registration.
    return db.execute('SELECT revision,digest,scope FROM mission_assessments_v1 WHERE event_id=? '
                      'ORDER BY revision DESC LIMIT 1', (event,)).fetchone() or db.execute(
        'SELECT revision,digest,NULL AS scope FROM sensor_batches_v1 WHERE event_id=? '
        'ORDER BY revision DESC LIMIT 1', (event,)).fetchone()


def recover_links(store, ops):
    """Pin pre-upgrade session facts even when their batch is no longer readable."""
    if not store.database.exists():
        return
    with store._db(write=True) as db:
        rows = db.execute("""SELECT i.event_id FROM mission_incidents_v1 i
            JOIN mission_observations_v1 o USING(observation_id)
            JOIN missions_v1 m USING(mission_id)
            WHERE m.mode='exercise' AND o.target_id='P04-SENSOR'
            AND NOT EXISTS (SELECT 1 FROM mission_assessments_v1 a WHERE a.event_id=i.event_id)""")
        for row in rows:
            event = row[0]
            mission = binding(db, event)
            if not mission:
                continue
            photo = store._find(db, mission['evidence_id'])
            link = linked(db, event)
            if not link and ops is not None:
                link = ops.execute("""SELECT json_extract(initial,'$.sensor_pin.revision') AS revision,
                    json_extract(initial,'$.sensor_pin.digest') AS digest FROM sessions
                    WHERE incident=? AND json_valid(initial) AND json_type(initial,'$.sensor_pin')='object'""",
                    (event,)).fetchone()
            if link:
                db.execute('INSERT INTO mission_assessments_v1 VALUES (?,?,?,?,?)',
                           (event, link['revision'], link['digest'],
                            canonical(dict(mission=mission, sha256=photo['sha256'])), utc_now()))
