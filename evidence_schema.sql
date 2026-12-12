BEGIN IMMEDIATE;

CREATE TABLE IF NOT EXISTS evidence (
    evidence_id TEXT PRIMARY KEY,
    robot_id TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('real_robot', 'mock_robot')),
    source_topic TEXT,
    capture_requested_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    source_capture_time TEXT,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png')),
    file_size INTEGER NOT NULL CHECK (file_size > 0),
    sha256 TEXT NOT NULL,
    file_path TEXT NOT NULL UNIQUE,
    mission_id TEXT,
    inspection_point_id TEXT,
    location_source TEXT CHECK (location_source IS NULL OR location_source = 'manual'),
    category TEXT,
    description TEXT NOT NULL DEFAULT '',
    risk_level TEXT,
    reported_by TEXT
);

CREATE INDEX IF NOT EXISTS evidence_received_at ON evidence(received_at, evidence_id);

CREATE TABLE IF NOT EXISTS evidence_events (
    id TEXT PRIMARY KEY,
    evidence_id TEXT NOT NULL UNIQUE REFERENCES evidence(evidence_id),
    reported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence_followups (
    evidence_id TEXT PRIMARY KEY REFERENCES evidence(evidence_id),
    event_id TEXT NOT NULL REFERENCES evidence_events(id)
);
CREATE INDEX IF NOT EXISTS followups_event ON evidence_followups(event_id);
CREATE TABLE IF NOT EXISTS evidence_spatial_v1 (
    evidence_id TEXT NOT NULL REFERENCES evidence(evidence_id),
    robot_id TEXT NOT NULL,
    dataset_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    catalog_version TEXT NOT NULL,
    map_version TEXT NOT NULL,
    registration_revision TEXT NOT NULL,
    registration_provenance TEXT NOT NULL,
    source TEXT NOT NULL,
    frame TEXT NOT NULL,
    clock TEXT NOT NULL,
    acquisition_time TEXT NOT NULL,
    pose_time TEXT NOT NULL,
    uncertainty_m REAL NOT NULL,
    method TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, yaw REAL NOT NULL,
    PRIMARY KEY (evidence_id, sha256, catalog_version, registration_revision)
);

CREATE TABLE IF NOT EXISTS sensor_batches_v1 (
    digest TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES evidence_events(id),
    batch_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    original BLOB NOT NULL,
    sources TEXT NOT NULL,
    UNIQUE (event_id, revision),
    UNIQUE (event_id, batch_id)
);

CREATE TABLE IF NOT EXISTS sensor_observations_v1 (
    digest TEXT NOT NULL REFERENCES sensor_batches_v1(digest),
    observation_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    native_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    observed_ns INTEGER NOT NULL,
    normalized TEXT NOT NULL,
    PRIMARY KEY (digest, observation_id),
    UNIQUE (digest, source_id, native_id)
);
CREATE INDEX IF NOT EXISTS sensor_asset_time ON sensor_observations_v1(digest, asset_id, observed_ns);
CREATE INDEX IF NOT EXISTS sensor_source_time ON sensor_observations_v1(digest, source_id, observed_ns);
CREATE INDEX IF NOT EXISTS sensor_time ON sensor_observations_v1(digest, observed_ns);
COMMIT;
