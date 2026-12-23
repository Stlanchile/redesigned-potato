BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS dispatch_orders_v1 (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, created_at TEXT NOT NULL,
    mission_id TEXT, target_id TEXT, related_incident_id TEXT, related_order_id TEXT,
    FOREIGN KEY (id, version) REFERENCES dispatch_versions_v1(order_id, version)
        DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS dispatch_created_v1 ON dispatch_orders_v1(created_at,id);
CREATE INDEX IF NOT EXISTS dispatch_mission_v1 ON dispatch_orders_v1(mission_id,target_id);
CREATE INDEX IF NOT EXISTS dispatch_related_event_v1 ON dispatch_orders_v1(related_incident_id);
CREATE INDEX IF NOT EXISTS dispatch_related_order_v1 ON dispatch_orders_v1(related_order_id);
-- One immutable order snapshot and one audit fact per version. No Swarm rows.
CREATE TABLE IF NOT EXISTS dispatch_versions_v1 (
    position INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES dispatch_orders_v1(id),
    version INTEGER NOT NULL CHECK(version>0), body TEXT NOT NULL, audit TEXT NOT NULL,
    UNIQUE(order_id,version)
);
CREATE TABLE IF NOT EXISTS dispatch_receipts_v1 (
    action_id TEXT PRIMARY KEY, scope TEXT NOT NULL, resource TEXT,
    request TEXT NOT NULL, response TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dispatch_notices_v1 (
    position INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL,
    order_id TEXT, version INTEGER, mission_id TEXT, body TEXT NOT NULL,
    UNIQUE(order_id, version),
    FOREIGN KEY (order_id, version) REFERENCES dispatch_versions_v1(order_id, version)
);
CREATE INDEX IF NOT EXISTS dispatch_time_v1 ON dispatch_notices_v1(created_at,id);
CREATE INDEX IF NOT EXISTS dispatch_notice_mission_v1 ON dispatch_notices_v1(mission_id);
CREATE TABLE IF NOT EXISTS dispatch_reads_v1 (
    id TEXT PRIMARY KEY, read_at TEXT NOT NULL, actor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dispatch_boundaries_v1 (
    source TEXT PRIMARY KEY, water INTEGER NOT NULL, active TEXT NOT NULL
);
COMMIT;
