BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS missions_v1 (
    mission_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('exercise','field')),
    catalog_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('planned','active','cancelled','closed')),
    created_at TEXT NOT NULL, activated_at TEXT, ended_at TEXT,
    operator TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS mission_targets_v1 (
    mission_id TEXT NOT NULL REFERENCES missions_v1,
    target_id TEXT NOT NULL, name TEXT NOT NULL, sequence INTEGER, requirement TEXT,
    PRIMARY KEY(mission_id, target_id),
    UNIQUE(mission_id, sequence)
);
CREATE TABLE IF NOT EXISTS mission_observations_v1 (
    observation_id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL, target_id TEXT NOT NULL,
    observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
    result TEXT NOT NULL CHECK(result IN ('normal','abnormal')),
    category TEXT, note TEXT NOT NULL, operator TEXT NOT NULL, provenance TEXT NOT NULL,
    supersedes TEXT UNIQUE,
    UNIQUE(mission_id, target_id, observation_id),
    FOREIGN KEY(mission_id, target_id) REFERENCES mission_targets_v1,
    FOREIGN KEY(mission_id, target_id, supersedes)
        REFERENCES mission_observations_v1(mission_id, target_id, observation_id)
);
CREATE INDEX IF NOT EXISTS mission_history_v1
    ON mission_observations_v1(target_id, provenance, observed_at, recorded_at);
CREATE TABLE IF NOT EXISTS mission_evidence_v1 (
    evidence_id TEXT PRIMARY KEY REFERENCES evidence,
    mission_id TEXT NOT NULL, target_id TEXT NOT NULL, observation_id TEXT,
    sha256 TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('observation','feedback')),
    feedback_for TEXT REFERENCES mission_incidents_v1(event_id),
    CHECK((purpose='feedback') = (feedback_for IS NOT NULL)),
    UNIQUE(evidence_id, observation_id),
    FOREIGN KEY(mission_id, target_id) REFERENCES mission_targets_v1,
    FOREIGN KEY(mission_id, target_id, observation_id)
        REFERENCES mission_observations_v1(mission_id, target_id, observation_id)
);
CREATE INDEX IF NOT EXISTS mission_photo_v1 ON mission_evidence_v1(mission_id, target_id, observation_id);
CREATE TABLE IF NOT EXISTS mission_incidents_v1 (
    event_id TEXT PRIMARY KEY REFERENCES evidence_events(id),
    evidence_id TEXT NOT NULL UNIQUE,
    observation_id TEXT NOT NULL REFERENCES mission_observations_v1,
    FOREIGN KEY(evidence_id, observation_id) REFERENCES mission_evidence_v1(evidence_id, observation_id)
);
CREATE INDEX IF NOT EXISTS mission_event_observation_v1 ON mission_incidents_v1(observation_id);
CREATE TABLE IF NOT EXISTS mission_followups_v1 (
    follow_up_id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL, target_id TEXT NOT NULL,
    reason TEXT NOT NULL, created_at TEXT NOT NULL,
    observation_id TEXT REFERENCES mission_observations_v1,
    event_id TEXT REFERENCES mission_incidents_v1, order_id TEXT,
    outcome TEXT, reviewed_at TEXT, reviewer TEXT,
    reviewed_observation_id TEXT REFERENCES mission_observations_v1,
    FOREIGN KEY(mission_id, target_id) REFERENCES mission_targets_v1
);
CREATE INDEX IF NOT EXISTS mission_open_v1 ON mission_followups_v1(reviewed_at, mission_id, target_id);
CREATE TABLE IF NOT EXISTS mission_links_v1 (
    follow_up_id TEXT NOT NULL REFERENCES mission_followups_v1,
    mission_id TEXT NOT NULL, target_id TEXT NOT NULL, linked_at TEXT NOT NULL,
    PRIMARY KEY(follow_up_id, mission_id),
    FOREIGN KEY(mission_id, target_id) REFERENCES mission_targets_v1
);
CREATE TABLE IF NOT EXISTS mission_reports_v1 (
    mission_id TEXT PRIMARY KEY REFERENCES missions_v1,
    generated_at TEXT NOT NULL, snapshot TEXT NOT NULL, sha256 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mission_audit_v1 (
    action_id TEXT PRIMARY KEY, mission_id TEXT NOT NULL REFERENCES missions_v1,
    operator TEXT NOT NULL, recorded_at TEXT NOT NULL, revision INTEGER NOT NULL,
    transition TEXT NOT NULL, request TEXT NOT NULL, response TEXT NOT NULL,
    UNIQUE(mission_id,revision)
);

CREATE TABLE IF NOT EXISTS mission_assessments_v1 (
    event_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    digest TEXT NOT NULL,
    scope TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    PRIMARY KEY(event_id, revision)
);

CREATE TABLE IF NOT EXISTS mission_choices_v1 (
    mission_id TEXT NOT NULL REFERENCES missions_v1,
    revision INTEGER NOT NULL,
    choice TEXT NOT NULL,
    PRIMARY KEY(mission_id,revision)
);
COMMIT;
