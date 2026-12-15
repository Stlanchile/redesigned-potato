# Simulated indicator operations

Use the [development setup](../docs/development.md) in a dedicated worktree.
For Python with the Vite session proxy, run

```sh
.venv/bin/python -m scripts.isolated_dev dev --port 5180 --backend-port 8880 --simulate-devices
```

For direct Python use `backend --port 8880 --simulate-devices` in place of the
dev arguments. Sign in at /auth/login using the worktree session file. The launcher
uses data/development/device-exercise for synthetic evidence and devices.sqlite3.
Python defaults to disabled and refuses simulation outside loopback development.
No live robot, model or Swarm service is needed. For Node only, run
`python3 -m scripts.isolated_dev mock --port 5180`. The visible mock stores
state until process exit. Never use real evidence or credentials.

## Requests

All seven routes require the existing operator and origin checks. See [OpenAPI](openapi.json)
for exact fields and [the browser client](../frontend/src/devices.js) for same-origin calls.
Discovery lazily seeds one exercise incident and returns its incident_id with the registry.
Pass that ID or an existing reported mock_robot event whose original matches its digest
and whose inspection point is exactly P04-SENSOR. Managed evidence additionally needs
a current exercise observation and mission binding. Point-level P04 is insufficient.

1. GET /api/devices. Select an available device with no hold or outstanding command.
2. POST /api/device-operations with a unique action_id, device_id, incident_id,
   expected_revision from the device, capability set_indicator and parameters containing
   only indicator (off, amber or green). A successful creation returns 201.
3. POST /api/device-operations/{id}/actions separately for submit, then authorize or reject.
   Once authorized, choose either revoke or dispatch in a separate POST. Each action requires a
   fresh action_id and the latest operation expected_revision. Successful actions return 200.
4. GET /api/device-operations/{id} for current records and ordered events. GET
   /api/device-operations accepts optional incident_id and device_id filters and a limit
   from 1 to 100 (default 25), newest creation first.

Revisions are positive safe integers. Equivalent JSON numbers such as 1, 1.0 and 1e0
share one canonical revision. Exact canonical retries return the original receipt,
including after restart in Python.
Dispatch receipts show dispatched even when the current detail already shows verified.
A reused ID with different valid input returns 409 action_conflict. Other conflicts include
revision_conflict, device_conflict, scope_conflict, invalid_transition, expired and
invalid_evidence. Refresh the operation and device before making another decision.
Invalid requests, unauthorized access, unknown IDs and disabled simulation return
400, 403, 404 and 404 respectively.

## Lifecycle

Each transition increments the operation revision and appends one event.
Proposed operations move to pending_authorization on submit. Rejection is terminal.
Authorization pins one immutable proposal and expires with it, five minutes after
creation. Revocation is terminal. It preserves the original authorization and records
the operator and action ID in the journal. Only one of revoke and dispatch can win.
Proposed, pending and authorized operations can expire. Dispatch consumes the
authorization, advances the device revision and reserves the indicator. Completion
advances the device revision again. Only a valid readback updates reported state.

| Registered device | Outcome after dispatch |
| --- | --- |
| sim-success | acknowledged → readback_received → verified |
| sim-refusal | failed with a negative acknowledgment |
| sim-timeout | acknowledged → timed_out at deadline, held |
| sim-ambiguous | unknown, held |
| sim-mismatch | acknowledged → readback_received → verification_failed |
| sim-unavailable | proposal rejected before dispatch |

The command deadline is the earlier of authorization expiry and 30 seconds from
dispatch. Deadlines are evaluated on access, including stream polling. Missing
or invalid acknowledgment timestamps, uncorrelated replies and interrupted execution
can leave an unknown outcome. Timestamps use UTC with three fractional digits and
must fall between dispatch and processing, before the deadline. A stale,
uncorrelated or poor-quality observation also leads to unknown. Timeout and unknown
hold only that device across Python restarts. There is no release or outcome-setting API.

Python keeps raw adapter replies in private diagnostics. For insufficient readback,
verification returns unknown with null observed and readback fields. The operation
omits the invalid readback. Verification never resolves incidents, missions or orders.

GET /api/device-operations/{id}/stream replays DeviceEvent records after a nonnegative
integer cursor, then follows the journal. Last-Event-ID overrides the after query
parameter. Both default to zero when absent. Each frame has a numerical id matching
sequence, followed by one JSON data line. Sequences start at 1 and event_id is
operation_id/sequence. Ignore heartbeat comments. Reconnect after the last processed
sequence. The browser client closes on malformed data or transport errors and calls
onError with an Error. Renew authentication if the stream closes because the seat expired.

## Independent simulator feedback

Only the first committed dispatch may invoke the in-process gateway. There is no
feedback endpoint. The immediate simulator can finish before POST returns. With
controlled delivery, GET and SSE expose each committed step independently.

| Revision | State on success | Device projection |
| --- | --- | --- |
| 4 | dispatched | desired set, command outstanding |
| 5 | acknowledged | unchanged |
| 6 | readback_received | previous reported value retained |
| 7 | verified | reported updated, reservation released |

A mismatch also publishes the actual reading. Refusal releases the reservation
without changing reported. Timeout and uncertainty release it with a persistent hold.
A positive ACK alone never changes reported. ACK.at must be no later than
readback.observed_at. Each timestamp must also be no later than processing time.
At the deadline, timeout wins even during verification.

Duplicate feedback cannot advance the journal twice. Discard early readings and
ignore replays through the latest early timestamp for each indicator value.
Wait for a new reading after ACK. Invalid identity on bound feedback, conflicting
ACKs, invalid verification or explicit uncertainty end active execution as unknown.
Late callbacks cannot change terminal results. Python merges private diagnostics
under the original command ID and caps exception notes at eight. Raw fields never
appear in operation detail, receipts or the stream.

## Execution verification and review

GET detail includes verification_summary, review_status and reviews. History, lifecycle
events and dispatch receipts retain their original shapes. The summary is null until
execution ends. Use the enclosing proposal, command, authorization and event journal
for incident, device and authorization bindings. Match command_id, terminal_revision
and terminal_at to the terminal event. A non-null readback_sequence points to the
committed observation event. observed_at is the observation time.

| State | ACK | Verification | Update reported | Set hold | Review |
| --- | --- | --- | --- | --- | --- |
| proposed, pending_authorization, authorized, rejected, revoked, expired | none | absent | no | no | not_required |
| dispatched | waiting | absent | no | no | not_required |
| acknowledged, readback_received | yes | absent | no | no | not_required |
| verified | yes | verified | measured | no | not_required |
| verification_failed | yes | verification_failed | measured | no | pending |
| failed | negative | absent | no | no | pending |
| timed_out | as committed | absent | no | yes | pending |
| unknown | as committed | absent or unknown | no | yes | pending |

A closed instance, terminal command or lost reservation cannot advance the journal.
Restart interrupts active commands before expiry handling. Otherwise processing at or
after min(authorization expiry, dispatch + 30 seconds) wins over feedback and verifier
completion. Ignore equivalent duplicates. Reject conflicts before new feedback checks.
Check supplied bindings, then ACK type and time, or source, quality, time and state.
Filter early replays before checking ACK order. UTC timestamps use milliseconds and
allow equality. Recheck the active reservation and deadline after the verifier returns.

| reason_code | Fact | Regression |
| --- | --- | --- |
| match, mismatch | Valid state equals or differs from desired | GatewayHTTP live and mismatch |
| device_refused | Negative ACK | deviceJourney |
| ack_timeout, readback_timeout, verification_timeout | Waiting for ACK, reading or verifier | Decisions.test_deadlines_and_recovery |
| correlation_mismatch | Wrong operation, command, device, authorization or incident | Decisions.test_feedback_reasons |
| invalid_ack | Missing command ID or invalid acceptance | Decisions.test_ack_and_reading_checks |
| invalid_source, invalid_quality | Source differs from simulation or quality differs from good | Rules.test_priority |
| invalid_timestamp | Bad UTC, bounds or ACK order | GatewayTests.test_reading_before_ack_timestamp and Decisions |
| invalid_state | Wrong shape or indicator value | Decisions.test_feedback_reasons |
| conflicting_ack, conflicting_readback | Different or invalid repeat | Decisions and controlled Node delivery |
| verifier_error, verifier_inconsistent | Verifier threw or disagreed with built-in result | Decisions and controlled Node delivery |
| reported_uncertain | Explicit uncertain feedback | deviceJourney |
| restart_interrupted | Active operation at startup | GatewayHTTP.test_recovery |
| outcome_unknown | Delivery or persistence failure without reliable detail | GatewayTests.test_delivery_exception_and_legacy_diagnostics |
| legacy_unavailable | Old terminal record lacks diagnostic facts | tests/device_upgrade.py |

Checks distinguish passed, failed, not_run and unavailable (missing historical evidence).
An interrupted verification may retain a committed reading with source simulation and
quality good. This does not establish a comparison. Only mismatch has differences.
Unknown verification keeps its own observed and readback null. Rejected input and
exception text remain private. Origin recorded denotes a saved terminal summary.
Origin legacy uses existing terminal facts only.

POST /api/device-operations/{id}/reviews accepts JSON up to 16384 bytes. For example

```json
{"action_id":"check-1","expected_revision":7,"command_id":"CMD-example","opinion":"inconsistent","note":"目标为琥珀色，回读为绿色。"}
```

Opinions are consistent, inconsistent or inconclusive. Render the note as plain text.
After ECMAScript trim, allow 1–500 Unicode code points, excluding unpaired surrogates
and C0/C1 controls other than TAB, LF and CR (also exclude DEL). Reject extra keys.
The server returns 201 with review_id, operation_id, command_id, terminal_revision,
sequence, actor, at, opinion and trimmed note. The actor identifies the shared operator seat.
The first entry changes pending to recorded. Append more with unique action IDs using
the same terminal revision. Serialize by commit order within each operation. Retrying
the same normalized input returns the original receipt. Changing the operation or input
under a used key causes 409 action_conflict, including keys used by lifecycle actions.
Other 409 codes are invalid_transition, revision_conflict and scope_conflict.
Refresh with devices.get(id) after devices.review(id, body). Reviews leave the SSE
cursor, machine result, reservation, hold, authorization and delivery count unchanged.
There is no edit, delete, unlock or resend action.
