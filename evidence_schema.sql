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
COMMIT;
