# Agent OS baseline

Reviewed December 17, 2026 against `main` at `6d2f4133c116691d6363089f1ea9830a3b96fda0`. The `agent-os-implementation` branch adds features alongside that tree. No existing route or agent tool is removed.

## Entry points and responsibilities

| Concern | Existing ownership |
| --- | --- |
| CLI / process / application | `bin/agent.js`, `agent/cli/`, `agent/application/run-agent.js`, `agent/application/run-session.js`; the package's existing `agent` binary and `npm start` remain unchanged. |
| HTTP / auth / browser | `web/server.js` -> `web/server/WebServer.js` -> `web/server/ServerImplementation.js`; assembled controllers, `RouteInventory.js`, `agent/config/ConsoleAuth.js`; browser Home and Console in `web/public/home.html`, `index.html` and their modules. |
| Runtime / tools | `agent/runtime/AgentRun.js`, `RunManager.js`, `RunScheduler.js`, `IterationRunner.js`, `ActionProcessor.js`, `DelegationRunner.js`, `agent/host/`, `agent/tools/`, and providers under `agent/providers/`. |
| Registry / policy | `agent/registry/` loads agent/tool definitions; `agent/policy/PolicyEngine.js`, `ApprovalManager.js`, `ApprovalStore.js` and `AuditLog.js` own existing tool policy and approvals. Console auth is separate from the agent tool policy. |
| Projects / UI data | `agent/projects/ProjectRegistry.js`, `ProjectStore.js`, `Layout.js`, `ProjectContext.js`, `agent/config/SettingsStore.js`, `agent/dashboard/WidgetStore.js` and `WidgetSource.js`; the existing project Console owns terminal and file panels. |
| Events / schedules | `agent/events/` owns context, validation, redaction and projection; `EventStoreRepository.js` appends the durable log; `agent/schedule/ScheduleStore.js` owns stored schedule configuration, not a general durable work queue. |

### Existing request flows

```text
Browser -> console auth/routing -> POST /api/tasks or /api/projects/:id/tasks
  -> validate access and reserve/admit -> HTTP 202 where accepted
  -> run-agent -> RunManager / RunScheduler -> AgentRun / IterationRunner
  -> provider + ActionProcessor -> tool host / policy / approval
  -> EventBus -> streaming projection + EventStore / sessions / journal
```

`web/server/routes/tasks.js` starts accepted work without waiting for its final answer. The existing scheduler holds live and queued run state in maps. Model and tool calls, and any approval, can take time even though the HTTP request has returned. The delegated path passes through `ActionProcessor` to `DelegationRunner`; the parent iteration awaits child work and children run under the same runtime, not a separate durable Worker service. Neither the HTTP 202 nor events alone prove retained queue ownership or automatic Worker restart.

## Persistence, restart, upgrade

See the [persistence baseline](data-baseline.md) for the detailed collection map and restart, migration, backup and restore evidence.

| Logical records | Existing persistence / source of truth |
| --- | --- |
| Project registry and project profile | Central workspace registry (`ProjectStore`, `Layout`) and per-project profile; project folders and runtime data roots are distinct. The registry is JSON and replaced atomically. |
| Sessions, memory, discussion, file checkpoints | `SessionRepository`, `MemoryRepository`, `TranscriptRepository`, `FileCheckpointRepository`; project data via `DataRoot`. A file checkpoint is not a paused Worker checkpoint. |
| Journal, events, usage and archive | Day or segment JSONL for appendable records plus repository-specific JSON indexes and payloads where applicable. The normalized public event view is a projection, not queue ownership. |
| Settings, approvals, widget definitions, schedules | `SettingsStore`, `ApprovalStore`, `WidgetStore`, `ScheduleStore`; corresponding runtime state can be separate. `SecretStore` remains outside this feature. |
| Project lock and active work | `RunLock` is a per-root process guard with explicit stale-lock recovery. `RunManager`/`RunScheduler` live maps are not durable task claims. Interrupted runs may have saved session data and a continuation path; that is not automatic resumption of an active lease. |

No relational database backend was selected for this branch. Existing version labels and legacy copying are in `SchemaVersion`, `ProjectMigration` and `DataRoot`. They are not replaced by the new catalog versioning. Existing session rewind and archive management are distinct from a coordinated backup of the service. This review did not establish full-service backup/restore or crash recovery for the existing live queues.

## Quality baseline

See the [exact test baseline](test-baseline.md) for the complete workflow inventory, unchanged reference results, known candidate regressions and coverage gaps.

- Local base: Linux, Node 22.24.0, npm 10.9.9. `npm ci --ignore-scripts`, `npm run check`, `npm run build`, `npm run lint`, and CLI `--help` ran. The unchanged events, project-store migration and queued-cancel test files passed under `ci/test-network.sh`. The contrast token gate passed 46/46. This was a targeted baseline, not a local repeat of full CI.
- Existing `Test`: syntax, lint and token contrast plus the isolated Docker slim install without optional dependencies. Existing `P0 regression`: focused and full Linux Node 20/22/24 and Windows Node 22 matrices, Linux loopback isolation, Linux Node 22 coverage, real Chrome browser, accessibility, Lighthouse and performance jobs, and the P1 event-loop benchmark. `P1 sandbox integration` checks real Linux container isolation and toolchains; `Docker commands smoke` checks the Linux Compose/bwrap command path. Nightly git and provider workflows are separately configured; the PR evidence is not evidence of those runs.
- Verified base PR runs: [P0](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558537), [Test](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558477), [P1](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558484), [Docker](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558493), including [Windows](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558537/job/154275104498). This is evidence for the merged base, not for new code. Windows network isolation was not exercised by that Windows job. Windows app isolation and project-attributed memory remain unproved.
- Candidate gaps requiring runtime evidence: provider/approval preservation for any eventual Supervisor migration, production worker ownership and durable delivery across process restarts, Linux and Windows app sandbox, target-host startup/cleanup, full system backup and restore, and performance on a defined target VPS.

## Decisions

| ADR | Status | Decision and tradeoff |
| --- | --- | --- |
| 01: Side-by-side preview | Accepted for this branch | Keep the current CLI, control plane, event contract, and UI. Add an opt-in desktop route and no mandatory database or runtime dependency. A framework swap or replacing the Console would force unrelated migration and regressions. |
| 02: Local versioned snapshots | Accepted for this branch | Existing atomic file/lock conventions fit small opt-in catalogs and benign job fixtures. Use bounded, private JSON on a local hard-link capable filesystem. External transactional DB, multiple hosts, and automatic lock takeover are not approved or implied. Choose a production backend only with measured writer contention and crash recovery. |
| 03: Declarative app trust boundary | Accepted for cards only | The admin view allows fixed text cards with zero capabilities and dependencies. Entry names are identifiers, not file paths. Do not execute discovered code or infer permissions from an app declaration. A child process provides a crash boundary, not filesystem, network, or resource isolation. |
| 04: Supervisor and Worker | Proposed | Retain the current runtime until a mediated, scoped Worker interface has authority and effect recovery. A one-shot trusted manifest inspector is evidence for the queue/IPC shape, not a replacement for delegation. |
| 05: Package SDK, permission model, and platforms | Proposed | Typed system/user/project scopes and capability declarations are groundwork. General runtime grants, policy mediation, project identity, effects, quotas and cross-platform sandbox need design and verification before a release. |
| 06: Single-owner v1 Desktop | Accepted for opt-in layout | One configured owner per service installation. Only the existing live password-issued session anchors this mode, with explicit private-layout enablement and owner-only password custody. Shared admin/scoped tokens keep current permissions and gain no owner access. There is no account identity inference or shared project/layout migration. |
