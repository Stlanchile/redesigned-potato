"""Only explicit editioned exercise instances use the seven-check rules."""

from roadwatch_records import ensure, found, token
from roadwatch_spatial.exercise import targets

from .store import OPERATOR, canonical, coverage, get, identifier


def scope(db, mid, point=None, *, active=False):
    mission = get(db, token(mid))
    found(mission if mission['mode'] == 'exercise' else None)
    if active:
        ensure(mission['status'] == 'active', '任务尚未启动或已经结束')
    if point is not None:
        found(
            db.execute(
                'SELECT 1 FROM mission_targets_v1 WHERE mission_id=? AND target_id=?', (mid, token(point))
            ).fetchone()
        )
    return mission


def instance(db, plan, due, now):
    key = (plan['id'], due)
    prior = db.execute('SELECT mission_id FROM next_instances WHERE plan_id=? AND due_at=?', key).fetchone()
    if prior:
        return prior[0]
    mid = identifier('MIS')
    db.execute(
        """INSERT INTO missions_v1(mission_id,title,mode,catalog_version,status,created_at,operator,revision)
                  VALUES (?,?,'exercise',?,'planned',?,?,1)""",
        (mid, plan['title'], plan['template'], now, OPERATOR),
    )
    fixed = plan['targets'] or targets()
    for seq, row in enumerate(fixed, 1):
        db.execute(
            'INSERT INTO mission_targets_v1 VALUES (?,?,?,?,?)',
            (mid, row['target_id'], row['name'], seq, row['requirement']),
        )
    snapshot = dict(plan=plan, due_at=due, targets=fixed, round_id=mid)
    db.execute(
        'INSERT INTO next_instances VALUES (?,?,?,?,?)', (*key, mid, plan['terminal_id'], canonical(snapshot))
    )
    result = dict(mission_id=mid, status='planned', revision=1, coverage=coverage(db, mid))
    db.execute(
        'INSERT INTO mission_audit_v1 VALUES (?,?,?,?,?,?,?,?)',
        ('schedule.' + mid, mid, OPERATOR, now, 1, 'create', canonical(snapshot), canonical(result)),
    )
    return mid


def original(db, evidence, mid, eid, point=None, *, purpose='observation'):
    row = found(
        db.execute(
            """SELECT p.*,e.robot_id,e.received_at,e.capture_requested_at,e.file_size,e.source_type,e.mime_type,
        ev.id AS event_id FROM mission_evidence_v1 p JOIN evidence e USING(evidence_id)
        LEFT JOIN evidence_events ev USING(evidence_id)
        WHERE p.mission_id=? AND p.evidence_id=? AND p.purpose=? AND p.sha256=e.sha256
        AND e.source_type='mock_robot' AND e.inspection_point_id=p.target_id AND e.mission_id=p.mission_id""",
            (mid, token(eid), purpose),
        ).fetchone()
    )
    ensure(point is None or point == row['target_id'], '原件点位不符', 'EVIDENCE_CONFLICT')
    data = evidence._read_original(evidence._find(db, eid))
    return dict(row), data


def observation(db, mid, oid, point=None):
    row = found(
        db.execute(
            """SELECT * FROM mission_observations_v1 o WHERE mission_id=?
        AND observation_id=? AND provenance='exercise'
        AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 WHERE supersedes=o.observation_id)""",
            (mid, token(oid)),
        ).fetchone()
    )
    ensure(point is None or row['target_id'] == point, '观察与点位不符', 'EVIDENCE_CONFLICT')
    return dict(row)
