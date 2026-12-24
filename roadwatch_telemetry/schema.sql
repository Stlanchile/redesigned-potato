CREATE TABLE IF NOT EXISTS sources (
    scope TEXT PRIMARY KEY, registration TEXT NOT NULL, last_poll TEXT
);
CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL REFERENCES sources,
    settings TEXT NOT NULL, UNIQUE(scope, settings)
);
CREATE TABLE IF NOT EXISTS samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL REFERENCES sources, channel TEXT NOT NULL, sampled_at TEXT NOT NULL,
    assignment INTEGER NOT NULL REFERENCES assignments,
    payload TEXT NOT NULL, late INTEGER NOT NULL, conflict INTEGER NOT NULL DEFAULT 0,
    future INTEGER NOT NULL, received_at TEXT NOT NULL, ttl_limit REAL,
    UNIQUE(scope, channel, sampled_at)
);
CREATE INDEX IF NOT EXISTS chronological ON samples(scope, channel, sampled_at) WHERE future=0;
CREATE INDEX IF NOT EXISTS future_receipts ON samples(scope, received_at) WHERE future=1;
CREATE TABLE IF NOT EXISTS gaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL REFERENCES sources, channel TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, reason TEXT NOT NULL, sampled_at TEXT
);
CREATE INDEX IF NOT EXISTS gaps_time ON gaps(scope, channel, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS open_gap ON gaps(scope, channel) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, alert_id TEXT UNIQUE NOT NULL,
    scope TEXT NOT NULL REFERENCES sources, channel TEXT NOT NULL,
    assignment INTEGER NOT NULL REFERENCES assignments,
    active INTEGER NOT NULL, pending INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox ON alerts(scope, pending, id);
CREATE INDEX IF NOT EXISTS recent ON alerts(scope, id);
CREATE UNIQUE INDEX IF NOT EXISTS one_episode ON alerts(scope, channel) WHERE active=1;
CREATE TABLE IF NOT EXISTS changes (
    alert_id TEXT NOT NULL REFERENCES alerts(alert_id), version INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(alert_id,version)
);
CREATE TABLE IF NOT EXISTS receipts (
    scope TEXT NOT NULL REFERENCES sources, action_id TEXT NOT NULL,
    alert_id TEXT NOT NULL REFERENCES alerts(alert_id), request TEXT NOT NULL, response TEXT NOT NULL,
    PRIMARY KEY(scope,action_id)
);
CREATE TABLE IF NOT EXISTS pinned (
    alert_id TEXT PRIMARY KEY REFERENCES alerts(alert_id),
    sample_id INTEGER REFERENCES samples(id) ON DELETE RESTRICT,
    basis TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pins ON pinned(sample_id);

-- Only the summary above changes. The decision, receipt and pinned evidence
-- are immutable, including when retention runs.
CREATE TRIGGER IF NOT EXISTS keep_change BEFORE UPDATE ON changes
BEGIN SELECT RAISE(ABORT, 'immutable change'); END;
CREATE TRIGGER IF NOT EXISTS retain_change BEFORE DELETE ON changes
BEGIN SELECT RAISE(ABORT, 'immutable change'); END;
CREATE TRIGGER IF NOT EXISTS keep_receipt BEFORE UPDATE ON receipts
BEGIN SELECT RAISE(ABORT, 'immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS retain_receipt BEFORE DELETE ON receipts
BEGIN SELECT RAISE(ABORT, 'immutable receipt'); END;
CREATE TRIGGER IF NOT EXISTS keep_pin BEFORE UPDATE ON pinned
BEGIN SELECT RAISE(ABORT, 'immutable basis'); END;
CREATE TRIGGER IF NOT EXISTS retain_pin BEFORE DELETE ON pinned
BEGIN SELECT RAISE(ABORT, 'immutable basis'); END;
