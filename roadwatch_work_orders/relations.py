"""Validate persisted event and mission relationships in batches, without initializing stores."""
import json
from contextlib import contextmanager
from time import monotonic

from .common import Problem, consistent, missing


class Relations:
    def __init__(self, path, reader, verify):
        self.path, self.reader, self.verify = path, reader, verify

    @contextmanager
    def snapshot(self):
        try:
            self.path.stat()
        except FileNotFoundError:
            yield None
            return
        with self.reader(self.path, monotonic() + 2) as db:
            yield db

    def events(self, ids):
        if not ids:
            return {}
        with self.snapshot() as db:
            if db is None:
                return {}
            rows = db.execute("""
                SELECT ev.id,e.evidence_id,e.source_type,e.inspection_point_id,e.category,e.robot_id,
                       p.evidence_id AS managed,p.mission_id,p.target_id,p.purpose,p.sha256=e.sha256 AS intact,
                       i.observation_id,m.mode,m.catalog_version,o.observed_at,o.category AS observed_category
                FROM json_each(?) ids
                JOIN evidence_events ev ON ev.id=ids.value
                JOIN evidence e ON e.evidence_id=ev.evidence_id
                LEFT JOIN mission_evidence_v1 p ON p.evidence_id=e.evidence_id
                LEFT JOIN mission_incidents_v1 i ON i.event_id=ev.id AND i.evidence_id=e.evidence_id
                     AND i.observation_id=p.observation_id
                LEFT JOIN mission_observations_v1 o ON o.observation_id=i.observation_id
                     AND o.mission_id=p.mission_id AND o.target_id=p.target_id
                LEFT JOIN missions_v1 m ON m.mission_id=o.mission_id
            """, (json.dumps(list(ids)),))
            result = {}
            for row in rows:
                binding = None
                if row['managed']:
                    consistent(row['mode'] and row['intact'] and row['purpose'] == 'observation'
                               and row['target_id'] == row['inspection_point_id']
                               and (row['mode'] == 'exercise') == (row['source_type'] == 'mock_robot'))
                    binding = {k: row[k] for k in ('mission_id', 'mode', 'catalog_version', 'target_id',
                                                    'observation_id', 'observed_at', 'evidence_id')}
                    binding['category'] = row['observed_category']
                result[row['id']] = dict(incident_id=row['id'], mission_id=row['mission_id'],
                                         target_id=row['inspection_point_id'], evidence_id=row['evidence_id'],
                                         robot_id=row['robot_id'], fixture=row['source_type'] == 'mock_robot',
                                         category=row['category'], mission_binding=binding)
            return result

    def event(self, event):
        return self.events([event]).get(event) or missing()

    def mission(self, mid, point):
        with self.snapshot() as db:
            row = db.execute("""
                SELECT mode FROM missions_v1 m WHERE mission_id=? AND
                  (? IS NULL OR EXISTS(SELECT 1 FROM mission_targets_v1 t
                                      WHERE t.mission_id=m.mission_id AND t.target_id=?))
            """, (mid, point, point)).fetchone() if db else None
            if not row:
                raise Problem(400, '任务或点位不匹配', 'INVALID_REQUEST')
            return row['mode'] == 'exercise'

    def references(self, order, refs):
        event = order['related_incident_id']
        mid, point = order['mission_id'], order['target_id']
        invalid = Problem(400, '只能引用本事件或本任务点位已登记的证据', 'INVALID_EVIDENCE')
        if not event and not (mid and point):
            raise invalid
        with self.snapshot() as db:
            if db is None:
                raise invalid
            rows = db.execute("""
                SELECT e.file_path,e.sha256,e.file_size,coalesce(ev.id,f.event_id) AS event_id,
                       p.mission_id,p.target_id,p.purpose,p.observation_id,p.sha256 AS digest,
                       e.inspection_point_id, e.source_type
                FROM json_each(?) ids JOIN evidence e ON e.evidence_id=ids.value
                LEFT JOIN evidence_events ev ON ev.evidence_id=e.evidence_id
                LEFT JOIN evidence_followups f ON f.evidence_id=e.evidence_id
                LEFT JOIN mission_evidence_v1 p ON p.evidence_id=e.evidence_id
            """, (json.dumps(refs),)).fetchall()
            if len(rows) != len(refs):
                raise invalid
            for row in rows:
                if (row['mission_id'] != mid or point != row['inspection_point_id']
                        or event and event != row['event_id']
                        or mid and (point != row['target_id'] or row['digest'] != row['sha256']
                                    or not row['observation_id']
                                    or row['purpose'] == 'feedback' and not row['event_id'])
                        or (row['source_type'] == 'mock_robot') != order['fixture']):
                    raise invalid
                try:
                    self.verify(row)
                except OSError as exc:
                    raise Problem(409, '证据原图不可核验', 'EVIDENCE_CONFLICT') from exc
