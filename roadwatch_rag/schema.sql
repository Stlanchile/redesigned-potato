CREATE TABLE IF NOT EXISTS documents (
    document_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source TEXT NOT NULL,
    fixture INTEGER NOT NULL CHECK (fixture IN (0, 1)),
    status TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected')),
    incident_id TEXT,
    work_order_id TEXT,
    evidence_refs TEXT NOT NULL DEFAULT '[]',
    reviewed_by TEXT,
    reviewed_at TEXT,
    PRIMARY KEY (document_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS lesson_by_work_order
    ON documents (incident_id, work_order_id) WHERE work_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS embeddings (
    profile TEXT NOT NULL,
    document_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    vector TEXT NOT NULL,
    PRIMARY KEY (profile, document_id, version),
    FOREIGN KEY (document_id, version) REFERENCES documents (document_id, version)
);
