"""Verify a human-selected managed incident without changing evidence or invoking Swarm."""
from contextlib import closing, contextmanager
import json
import sqlite3

from roadwatch_missions.store import EXERCISE, OPERATOR, VERSION, binding, catalog, exercise_targets

from .common import Problem, require, valid
from .snapshot import instant


def validate(selection):
    require(isinstance(selection, dict) and selection.keys() == {
        'mission_id', 'mode', 'target_id', 'incident_id', 'observation_id', 'evidence_id', 'observed_at'})
    require(valid(selection['mission_id'], r'MIS-[a-f0-9]{32}') and
            valid(selection['incident_id'], r'EVT-API-[0-9A-F]{12}') and
            valid(selection['observation_id'], r'OBS-[a-f0-9]{32}') and
            valid(selection['evidence_id'], r'EV-[0-9A-F]{32}') and
            valid(selection['target_id'], r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}') and
            selection['mode'] in ('exercise', 'field'))
    try:
        instant(selection['observed_at'])
    except (ValueError, OverflowError) as exc:
        raise Problem() from exc


def match(ok):
    if not ok:
        raise Problem(409, 'EVIDENCE_CONFLICT', '无法核验同一任务、来源、点位、时间及上报原图，请保留待复核')


def verify(db, evidence, source, item, selected, interval=None):
    mid, target, mode = selected['mission_id'], selected['target_id'], selected['mode']
    event, oid, eid = selected['incident_id'], selected['observation_id'], selected['evidence_id']
    physical = source['origin'] == 'physical'
    match(item['source'] == source and source['robot_id'] and source['mission_id'] == mid and
          source['target_id'] == target and source['purpose'] == mode and physical == (mode == 'field'))
    bound = binding(db, event)
    version = VERSION
    if interval and not physical and mode == 'exercise' and target in {t['target_id'] for t in exercise_targets()}:
        version = EXERCISE
    else:
        match(target in catalog(mode))
    match(bound and bound['catalog_version'] == version and
          all(bound[k] == v for k, v in selected.items() if k != 'incident_id'))
    mission = db.execute('SELECT * FROM missions_v1 WHERE mission_id=?', (mid,)).fetchone()
    match(mission and mission['status'] in ('active', 'closed') and mission['activated_at'])
    match(db.execute("""SELECT 1 FROM mission_observations_v1 o JOIN mission_evidence_v1 p
                        USING (mission_id,target_id,observation_id)
                        JOIN mission_targets_v1 t USING (mission_id,target_id)
                        WHERE o.mission_id=? AND o.target_id=? AND o.observation_id=? AND o.result='abnormal'
                        AND o.provenance=? AND p.evidence_id=? AND t.sequence IS NOT NULL
                        AND NOT EXISTS(SELECT 1 FROM mission_observations_v1 WHERE supersedes=o.observation_id)""",
                     (mid, target, oid, mode, eid)).fetchone())
    photo = evidence._find(db, eid)
    match(photo and photo['managed'] and photo['event_id'] == event and photo['mission_id'] == mid and
          photo['inspection_point_id'] == target and photo['robot_id'] == source['robot_id'] and
          photo['source_type'] == ('real_robot' if physical else 'mock_robot') and
          photo['reported_by'] == OPERATOR and photo['category'] == bound['category'])
    audit = db.execute("""SELECT response FROM mission_audit_v1 WHERE mission_id=? AND transition='incidents'
                          AND operator=? AND recorded_at=? AND json_extract(response,'$.event_id')=?""",
                       (mid, OPERATOR, photo['reported_at'], event)).fetchall()
    match(len(audit) == 1)
    receipt = json.loads(audit[0][0])
    match(receipt.get('mission_id') == mid and receipt.get('observation_id') == oid and receipt.get('evidence_id') == eid)
    # A synthetic camera can carry a fixed fixture clock. Use gateway receipt time
    # only for an exercise. Field linkage requires an independently timed original.
    clock = 'source_capture_time' if physical else 'received_at'
    match(photo[clock])
    seen = instant(item['first_seen'])
    start = instant(mission['activated_at'])
    end = instant(mission['ended_at']) if mission['ended_at'] else None
    times = [seen, instant(bound['observed_at']), instant(photo[clock])]
    if item['channel'] != 'smoke':
        # Only smoke is state-only. A missing or invalid first scalar cannot
        # acquire a measurement time from the time of the HTTP poll.
        basis = item['basis']
        match(basis and basis['channel'] == item['channel'] and basis['available']
              and basis['freshness'] == 'fresh' and basis['quality'] == 'ok')
        times.append(instant(basis['sampled_at']))
    else:
        match(item['basis'] is None)
    if interval:
        match(min(times) >= instant(interval['start']) and
              (not interval['end'] or max(times) < instant(interval['end'])))
    match(min(times) >= start and (not end or max(times) <= end) and
          (max(times) - min(times)).total_seconds() <= 300)
    try:
        evidence._read_original(photo)
    except OSError:
        match(False)
    return dict(selected, robot_id=photo['robot_id'], sha256=photo['sha256'], catalog_version=version,
                photo_at=photo[clock], photo_clock=clock)


@contextmanager
def verified(evidence, source, item, selected, interval=None):
    if selected is None:
        yield None
        return
    match(evidence.database.is_file())
    # Reserve evidence before the telemetry write so a superseding observation
    # cannot commit between verification and association. No writes to this DB.
    with closing(sqlite3.connect(evidence.database.as_uri() + '?mode=rw', uri=True, timeout=.25)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN IMMEDIATE')
        db.execute('PRAGMA query_only=ON')
        try:
            link = verify(db, evidence, source, item, selected, interval)
        except (ValueError, TypeError, LookupError, OverflowError) as exc:
            raise Problem(409, 'EVIDENCE_CONFLICT', '任务证据不一致') from exc
        yield link
