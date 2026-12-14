# V0.10.0 simulated device operations

The contracts owner is the sole writer on `task/contracts/device-operations`, based on
`328ae19ff74020e4845b7eabb9586e7f2dd14988bd2c782f17433a3ff74e4cbc`.
This change covers contracts, roadwatch_devices, listener assembly and routing, the
isolated launcher, development mock, browser client, tests and completion checks.
Loopback ports 5180 and 8880 belong to this worktree.

## Decision

Keep the control service in the existing process. A synthetic registration references
the demo asset P04-SENSOR for context. The catalog, gateway and physical assets gain
no control capability. The simulator accepts no network addresses. Its adapter and
verifier consume transport-independent records. The Node implementation is independent
and ephemeral. Both follow the [same lifecycle](../../contracts/devices.md).

A work order owns assignment, human feedback and acceptance. Its approval cannot grant
dispatch authority. Browser timers, local storage and receipts in the standalone dispatch
exercise have no authority here. Verifying a device neither resolves an order nor closes
a mission. Operator identity is the existing shared authenticated seat. Individual identity
and separation of duties are deferred.

## Failure boundary

A single listener owns a simulation database. SQLite serializes revision checks and
receipt insertion. The evidence transaction excludes concurrent mission corrections
through the intent commit. Only the device database changes during dispatch. An
interruption after that commit can leave the external outcome unknowable. Restart
conservatively holds the affected indicator. Automatic delivery retries and operator
reconciliation are deliberately unavailable.

## Handoff

A future workspace can use the browser client and operation journal. A future gateway
must implement correlated delivery and readback without exposing transport fields in
proposal requests. Verification work owns quality policy and audited reconciliation.
Future Agent tools may list a filtered registry or recommend a bounded proposal for
operator review using the Tool Registry and normal policy and interrupt checks.
No execution tools are registered. Agent Core, LangGraph sessions, checkpoint IDs,
Swarm SSE and work order state remain independent.
