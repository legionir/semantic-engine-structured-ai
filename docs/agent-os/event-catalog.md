# Agent OS event catalog

## Package audit v1

[EventCatalog.js](../../agent/os/EventCatalog.js) owns the names used by the [producer and store validator](../../agent/os/Contracts.js) and [HTTP lifecycle projection contract](../../agent/os/HttpContract.js). State transitions and authorization remain with the existing catalog and static-service broker.

| Name | Meaning |
| --- | --- |
| `os.package.registered.v1` | Registered a new manifest at its exact identity and scope. |
| `os.package.removed.v1` | Removed installation metadata, not project data. |
| `os.package.updated.v1` | Made a newer compatible manifest active; kept the prior version. |
| `os.package.rolled-back.v1` | Activated the retained prior manifest. |
| `os.package.enabled.v1` | Re-enabled the installed metadata. |
| `os.package.disabled.v1` | Disabled the installed metadata. Invalidated applicable static-service grants. |
| `os.package.service-checked.v1` | Explicit local capability check with an allow, deny or approval-required decision. |
| `os.package.service-granted.v1` | An authorized local operator granted the exact installed pair static text access. |
| `os.package.service-revoked.v1` | The operator removed the consumer's static-service grant. |

The envelope is `{schemaVersion: 1, id, name, at, correlationId, actor, scope, payload}`. The event ID is generated once at creation, and `at` is Unix milliseconds. `correlationId` and `actor` are bounded opaque labels; the local CLI uses an operation correlation ID. `scope` is system, user or exact project. `payload` contains `packageId` and `version`; grant and revoke records may also carry `serviceId`. A service check instead carries its policy version, capability, decision and bounded reason, with no text or digest. The contract rejects unknown version, name, or extra fields rather than treating them as valid v1 data. The admin package-history view projects system lifecycle events only and omits the private correlation ID and payload. Explicit checks are in the offline registry history.

### Persistence and retry

These audit records are critical to their corresponding catalog mutation. The record and state are validated and published together in one atomic private snapshot. Invalid or future records make the store fail closed; there is no partial success that updates the package without its audit. There is no automatic retry of a command, late bus broadcast, or external event delivery. If a write outcome is uncertain, inspect the existing catalog `status` and `registry` before retrying. Same-manifest registration and no-op state/grant commands do not duplicate events. Guarded removal uses the exact scoped lifecycle event ID (not a decision-check event) and does not duplicate the previous matching removal or remove a later installation. An explicit capability check records each invocation; a stale rollback or incompatible expected version is refused. If the writer died with a lock, follow the existing safe recovery procedure before retrying. See the [persistence gate](persistence-gate.md) for interrupted publication evidence.

## Existing Core event delivery

The [Core event envelope](../../agent/events/EventValidator.js) and its existing public projections remain compatible. In-process consumers receive events without blocking the publisher on asynchronous listeners. A thrown exception or rejected promise from one listener is reported to the existing redacted log while other listeners receive the event once. Listener failure logs carry event type and process-local sequence plus bounded `run_id` and `turn_id` when recorded. No raw event payload is attached to these diagnostics. Re-emitting an event automatically would duplicate delivery to other subscribers, so a failed listener is not automatically retried.

The existing Core event store appends business events to per-day project JSONL through its serialized append queue. A failed append is logged; this is not an acknowledged durable outbox and there is no automatic redelivery guarantee. High-volume transient events stay in process and are not written to that store. These behaviors are separate from the atomic package audit above.

The manifest Worker uses its Task ID and Attempt ID across its local IPC and checkpoint, with both IDs visible in the existing authorized validation views when an attempt is recorded. The operator can match those IDs to standalone Worker outcomes and a [redacted attempt trace](worker-report.md). Package operations, preview validations, and Core runs do not share a production API-to-Worker trace yet. Do not infer a production run or approval from a preview Worker event or audit record.

### Private Run-linked validation events v1

The unmounted trusted Core adapter for fixed, pure manifest validation records `os.validation.task-admitted.v1`, `os.validation.attempt-checkpointed.v1`, and `os.validation.task-verified.v1`. These records are in the same private queue snapshot as the Task, accepted checkpoint or final verified state. The envelope has a stable event ID, recording time, exact project, Run, Task, correlation and nullable Attempt IDs. It includes no manifest, raw request key, proof digest, endpoint, or lease. Retrying admission with the same input does not add another event. Recording proof only adds the checkpoint event; a verified event requires separate finalization or recovery from durable proof. A recorded checkpoint can outlive a paused or cancelled attempt, but does not count as final verification. Previously stored linked rows and ordinary unlinked submissions get no invented history.

The existing private `trace TASK_ID` reads these records without changing the queue. The unmounted Core read helper can optionally pass one exact persisted event to local readers. Reader errors are isolated; no bus/event-store hook, external delivery, automatic redelivery, acknowledgement queue or general outbox is added. A trusted caller can explicitly retry observation for only its failed reader using the same event ID; it cannot re-execute validation. Read/notification failure does not roll back a committed Task or affect a later recovery. Past the retained Task, there is no extra event history or delivery guarantee.
