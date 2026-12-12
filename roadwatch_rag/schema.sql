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

-- Version 2 is additive. Never repurpose a legacy document@version#1.
CREATE TABLE IF NOT EXISTS knowledge_migrations (
    version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revisions (
    revision TEXT PRIMARY KEY, document_id TEXT NOT NULL, version INTEGER NOT NULL,
    metadata TEXT NOT NULL, digest TEXT NOT NULL, source_sha256 TEXT NOT NULL,
    extraction TEXT NOT NULL, state TEXT NOT NULL, attestation TEXT,
    UNIQUE(document_id, version),
    FOREIGN KEY(document_id,version) REFERENCES documents(document_id,version)
);
CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions,
    position INTEGER NOT NULL, section TEXT NOT NULL, page INTEGER,
    start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, text TEXT NOT NULL,
    sha256 TEXT NOT NULL, UNIQUE(revision,position)
);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(heading, content);
CREATE TABLE IF NOT EXISTS review_events (
    seq INTEGER PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions, digest TEXT NOT NULL,
    action TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS releases (
    revision TEXT PRIMARY KEY REFERENCES revisions, event INTEGER NOT NULL REFERENCES review_events,
    supersedes TEXT REFERENCES revisions
);
CREATE TABLE IF NOT EXISTS knowledge_conflicts (
    id INTEGER PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions,
    other TEXT NOT NULL REFERENCES revisions, opened INTEGER NOT NULL REFERENCES review_events,
    resolved INTEGER REFERENCES review_events
);
CREATE UNIQUE INDEX IF NOT EXISTS open_conflict ON knowledge_conflicts(revision,other)
    WHERE resolved IS NULL;
CREATE TABLE IF NOT EXISTS transmission_permissions (
    revision TEXT NOT NULL REFERENCES revisions, purpose TEXT NOT NULL,
    endpoint TEXT NOT NULL, digest TEXT NOT NULL, event INTEGER NOT NULL REFERENCES review_events,
    PRIMARY KEY(revision,purpose)
);
CREATE TABLE IF NOT EXISTS index_generations (
    profile TEXT PRIMARY KEY, generation TEXT NOT NULL, built_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chunk_vectors (
    profile TEXT NOT NULL REFERENCES index_generations, id TEXT NOT NULL REFERENCES chunks,
    vector TEXT NOT NULL, PRIMARY KEY(profile,id)
);
CREATE TABLE IF NOT EXISTS lesson_origins (
    document_id TEXT PRIMARY KEY, knowledge_refs TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS immutable_source BEFORE UPDATE OF
    document_id,version,category,title,body,source,fixture ON documents
    BEGIN SELECT RAISE(ABORT,'immutable source'); END;
CREATE TRIGGER IF NOT EXISTS immutable_revision BEFORE UPDATE OF
    revision,document_id,version,metadata,digest,source_sha256,extraction ON revisions
    BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE TRIGGER IF NOT EXISTS immutable_excerpt BEFORE UPDATE ON chunks
    BEGIN SELECT RAISE(ABORT,'immutable excerpt'); END;
CREATE TRIGGER IF NOT EXISTS immutable_history BEFORE UPDATE ON review_events
    BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER IF NOT EXISTS sealed_attestation BEFORE UPDATE OF attestation ON revisions
    WHEN OLD.attestation IS NOT NULL OR OLD.state != 'approved'
    BEGIN SELECT RAISE(ABORT,'sealed verification'); END;
CREATE TRIGGER IF NOT EXISTS retain_chunks BEFORE DELETE ON chunks
    BEGIN SELECT RAISE(ABORT,'immutable excerpt'); END;
CREATE TRIGGER IF NOT EXISTS retain_history BEFORE DELETE ON review_events
    BEGIN SELECT RAISE(ABORT,'immutable history'); END;
