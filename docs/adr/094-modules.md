# Accepted · V0.9.4 · Process and storage boundaries

At v0.9.3 (1152ae1) the 190 Python tests pass in a fresh checkout without frontend/dist. The threaded server shares charts and legacy events across instances, HTTP reads the initial session row and holds a runtime lock while polling. These are the boundaries being changed.

Keep one process. roadwatch_app assembles services, owns their lifetime and per-listener dashboard state. Transport enforces request limits, authorization, response framing and dispatch. Feature HTTP adapters receive dependencies from assembly. Runtime owns queries, graph execution, checkpoints and event synchronization. Tool adapters expose only authorized capabilities, with separate cached-status and capture interfaces. Agent Core owns message validation and human decisions. Operational services may consume Core contracts and lower-level stores. Configuration parsing and common utilities stay independent of those consumers. The check CLI is a composition entry point.

Evidence and mission tables deliberately share a database and transaction. Keep their write order, original image verification and journal coordination. Keep all paths, SQL schemas, graph names, serialized state and recovery identifiers stable. No migration. A future device gateway requires its own adapter and explicit capability authorization. No control path is approved here.
