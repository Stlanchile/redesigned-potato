from pathlib import Path

from evidence_store import SELECT, EvidenceImageError
from roadwatch_missions.store import VERSION, binding
from roadwatch_time import utc_now
from robot_gateway import Capture, RobotConfig
from .simulation import ASSET


def seed(store):
    # One transaction for capture and report. Never adopt a caller-created event.
    event = 'EVT-API-D00000000001'
    with store.recording() as (db, files):
        if not db.execute('SELECT 1 FROM evidence_events WHERE id=?', (event,)).fetchone():
            image = Path(__file__).resolve().parents[1] / 'roadwatch_evaluation/fixtures/grate.jpg'
            now = utc_now()
            capture = Capture('image/jpeg', image.read_bytes(), now, now, '/device-simulation')
            photo = store.insert_capture(db, files, RobotConfig(source='mock'), capture)
            store._annotate(db, photo['evidence_id'], dict(inspection_point_id=ASSET, category='other',
                            description='模拟指示灯演练', risk_level='low'), photo)
            db.execute('INSERT INTO evidence_events VALUES (?,?,?)', (event, photo['evidence_id'], now))
    return event


def resolve(store, db, incident):
    row = db.execute(SELECT + ' WHERE evidence_events.id=?', (incident,)).fetchone()
    if not row or row['source_type'] != 'mock_robot' or row['inspection_point_id'] != ASSET:
        return None
    mission = None
    if row['managed']:
        mission = binding(db, incident)
        if (not mission or mission['mode'] != 'exercise' or mission['catalog_version'] != VERSION
                or mission['mission_id'] != row['mission_id'] or mission['target_id'] != ASSET
                or db.execute('SELECT 1 FROM mission_observations_v1 WHERE supersedes=?',
                              (mission['observation_id'],)).fetchone()):
            return None
    try:
        store._read_original(row)
    except EvidenceImageError:
        return None
    return dict(evidence_id=row['evidence_id'], sha256=row['sha256'], source_type='mock_robot', mission=mission)
