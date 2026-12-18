# Local validation Worker report v1

Run `node bin/agent-os-catalog.js DIRECTORY report TASK_ID` as the local operator. Get the exact ID from `queue-validation` or `tasks`. The command opens the private validation snapshot read-only and returns one JSON object for that task. An unknown ID returns `OS_TASK_NOT_FOUND`. This is not a browser API, a worker-control command, or a production Supervisor report.

| Field | Meaning |
| --- | --- |
| `taskId`, `packageId`, `scope`, `status`, `updatedAt`, `result` | The stored task identity, manifest package and scope, current state and recorded outcome. |
| `phase`, `completed`, `remaining` | The current stage and which of schema/digest validation and queue finalization are proven. `proof-recorded` is still `running`. A historical completion without stored proof is shown as `historical-completion`; the report does not reconstruct evidence. |
| `attempt` | Exact attempt ID, worker ID, attempt number and outcome, or `null` if none is recorded. |
| `evidence` | Accepted schema-and-digest validation time, binding type and available Worker measurements. It omits the digest and manifest. A proof from a paused or superseded attempt may remain visible, but does not count as validation for a subsequent attempt. |
| `changedFiles` | Empty for this single-effect, pure validator. This describes package/workspace files, not the queue snapshot written by the controller. It is not a general file-change scanner. |
| `blocker` | Review required with an approve/refuse action, or operator pause with resume/cancel options. The report itself never performs either action. |
| `review` | Request actor, capability, reason and time, followed by the persisted local decision actor and time when decided. This is the manifest-only hold, not the production ApprovalManager. |
| `nextWake` | Persisted eligible due time or lease-expiry time with task/wake ID and reason; `null` when nothing is scheduled for this task. No automatic wake for a review hold. |

`workerReport` is validated by the [runtime schema](../../agent/os/WorkerReportSchema.js), including the requirements for a newly verified completion. The controller derives it from the same validated snapshot that enforces lease, clean child exit, accepted proof and finalization. The report is not an input to that process; submitting a report or a model-written summary cannot complete a task. No second report store, external delivery, manifest contents, lease token or internal path is exposed.

## Match a task to the Worker outcome

Run `node bin/agent-os-catalog.js DIRECTORY trace TASK_ID` against the same private store as the standalone `worker` process. The task ID is stable across retries. The daemon emits that `taskId` plus the exact `attemptId` and observed outcome for a completed processing call. The read-only trace matches both IDs and lists at most four recorded attempts in their original order, with attempt number, times, Worker label, outcome and whether a checkpoint was recorded. `priorAttemptCount` counts history not recorded by older stores; it does not invent those attempts. No lease token, request key, manifest, digest, path or runtime environment is included. A trace does not subscribe, schedule, retry or execute anything.

For the unmounted Core linkage fixture, join `report` to `trace` by Task ID and exact Attempt ID. The private trace and Worker outcome include the stored Run and correlation IDs only on linked tasks; the v1 report keeps its existing shape. A linked report still distinguishes a running attempt with no proof, recorded proof pending finalization, and a finished or recovered attempt. A completed report cannot name a still-running or paused attempt. Both commands are read-only, and `changedFiles` remains empty for static validation.

In the existing admin project Workspace, **Manifest Worker tasks** shows only that exact project's task IDs and latest recorded attempt IDs. A task that has not been claimed has no attempt ID. If the Worker stopped before logging an outcome, consult the stored trace; a recovered checkpoint need not produce an outcome line. This correlates local manifest validation only, not a production API request, Agent run, general Worker or external effect.
