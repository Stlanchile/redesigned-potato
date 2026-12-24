# RoadWatch HTTP contracts

[openapi.json](openapi.json) defines 76 HTTP operations in V0.11.2, including [telemetry and review](../docs/telemetry.md), [passive readiness](../docs/runtime-readiness.md), four [team and session queries](../docs/agent-team-overview.md) and seven [simulated device interactions](devices.md). Its component schemas use JSON Schema 2020-12. [coverage.json](coverage.json) records each operation ID, method, path template, API family and validation scope. Static pages and assets, upstream bridge routes and local maintenance commands are outside the HTTP operation inventory.

| Scope | Meaning |
|---|---|
| `consumer` | The dashboard or Swarm consumes the interaction. The schema covers the browser-facing fields and stable variants. |
| `representative` | An API-only interaction has a detailed schema and a representative scenario. |
| `inventory` | The operation is described. Detailed verification remains open and the entry records its scope. |

[examples.json](examples.json) contains synthetic values for positive and negative schema checks. Each entry names a component schema and gives the expected validity. Use these examples with HTTP scenarios to verify the deployment’s authorization and state transitions. Response schemas permit compatible additive fields. Request schemas restrict fields where the server rejects additional input.

## Request tracking and error recovery

Every declared response references the required `X-Request-ID` header. Application errors also require
`X-RoadWatch-Error-Code` and `X-RoadWatch-Recovery`. The OpenAPI extension `x-roadwatch-recovery`
defines the 29 code-to-action mappings. [Error samples](error-cases.json) exercise valid pairs and
invalid combinations independently of the 168 body examples. See the [integration guide](../docs/api-integration.md)
and the [standalone consumer](../docs/api-actions-example.mjs) for explicit reconciliation after response loss.

The [work orders and notifications](../docs/work-orders-inbox.md) extension adds ten operations.
The [telemetry journey](telemetry.mjs) adds four operations with 17 required status branches on each provider.
The two providers check all 246 schemas and 168 examples. The V0.11.1 paths, 226 schemas, coverage of 72 operations
and 144 examples are fingerprinted together with independent checks for the previous baseline. Original HTTP 0.10.7 declarations,
headers, coverage entries, 181 schemas and 104 examples are fingerprinted separately against
the V0.11.0 base. The original 62 operations retain their distinct minimums of 305 Python and
269 Mock status branches. The runner also checks each of the 43 dispatch status branches and
their required error codes on both providers, including both 200 and 202 action replies.

Both providers must demonstrate a success for every operation. Each check report also records observed
statuses and reason codes per operation in `completion.branches`. Schema compilation covers declarations
that have no reachable fixture. The Python outage journey injects failures at the local store boundary.
The mock has no SQLite store. A stream handshake counts once across all of its frames.

## Inspection categories

`AnomalyCategory` defines the 13 stable codes shared by evidence, observations, history and mission bindings.
Read the Chinese labels from `categories` in the evidence list or mission catalog. A draft may leave the
category empty. Reports and abnormal observations require a valid code. Normal observations omit the
category or use `null`. A knowledge document's `scope.categories` matches inspection codes exactly.
Its own document category uses the separate knowledge vocabulary.

## Stream and image validation

- Swarm SSE uses a numerical `id` and one `data` JSON envelope per blank-line-delimited frame. Apply `SseEvent` to each data value and compare the frame ID, `sequence`, `event_id` and requested session. The idle `: heartbeat` comment has no cursor. On reconnect, pass the last consumed sequence and check the next sequence. In a full replay, every modern `tool.started` needs one terminal event with the same `call_id` and attribution. A pre-dispatch `tool.rejected` has its own call ID and no start. Interrupted calls close with `tool.failed`. Pre-registry tool records can omit the call ID and legacy knowledge responses can omit the contract marker.
- Robot streams use a five-byte header. Read the frame kind byte, then a four-byte unsigned big-endian payload length. A kind-zero record with zero length is a heartbeat. JPEG and PNG records use kinds one and two. The binary check validates frame boundaries, lengths and image signatures. An individual frame also carries gateway sequence and receive-time headers.
- Evidence image checks compare the original response bytes and MIME type with the stored metadata and its SHA-256.
- The spatial replay grid has a single signed byte per cell, in row-major order. Check byte length against JSON metadata and decode `-1` as unknown and `0`–`100` as percentage occupancy. Public replay contains synthetic data. Live spatial bindings can report unavailable.

## Validation scope

The JSON schemas describe the stable response fields. Some nested operational tool results carry open-ended objects, including integration-specific metadata, mission measurement projections and some historical spatial associations. The backend remains authoritative for evidence integrity, same-origin authorization, mission and approval transitions, source bindings and governance. Verify these constraints in provider scenarios using authorized synthetic records and temporary storage.

HTTP operation coverage records schema detail. Actual scenario results report the interactions, conditional statuses and streaming behavior exercised against each provider. Real camera availability, professional verification, and deployment-specific storage and credentials require independent validation.
