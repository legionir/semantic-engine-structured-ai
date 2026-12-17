# Persistence baseline (BASE-003)

Reference: unchanged `main` `6d2f4133c116691d6363089f1ea9830a3b96fda0`, tree `fabdfb3ca62a79a67dad3347785d29f78ccc0086`. This inventory describes existing storage, not the preview migration formats or a proposal to move product data. The baseline has no shared relational database or set of relational tables for these entities.

| Entity or collection | Source of truth | Derived, ephemeral or separate state |
| --- | --- | --- |
| Project record | `ProjectStore` / `ProjectRegistry`: registry JSON under the configured data home, or `Layout`'s workspace registry. It binds a project ID to its files. `ProjectContext` resolves the separate project data root. | Launcher records and status counters are projections. A file root is not a data root. |
| Agent definition | Project or shared definitions loaded by the existing registry; project customization is scoped to its project workspace. | Parsed registry entries and live agent instances are in memory. Per-agent JSONL journals record activity, not a second definition. |
| Live Run and queued Task | `RunManager` / `RunScheduler` and the conversation's admission state hold ownership, queue and active execution in memory; a per-root `RunLock` prevents concurrent use. | Agent and Task events, metrics and queued labels are evidence, not restartable queue claims. No baseline durable Assignment/Lease table exists for these live runs. |
| Session and run continuation | `SessionRepository` stores `sessions/<id>.json`, containing the saved turn context and status. | `sessions/index.json` is the listing; the live turn is separate. `SessionResume` consumes the saved checkpoint only after normal guarded admission. |
| Run review and file checkpoint | `RunSnapshots` associates review data with run IDs in the Git metadata directory. `FileCheckpointRepository` stores per-project `checkpoints/<id>.json`. | File rewind and run review are not worker queue checkpoints. They do not confer active execution ownership. |
| Event | `EventStoreRepository` persists `eventstore/YYYY-MM-DD.jsonl` under the record's data root. | Live events, public projections and `EventReplayIndex` are not a second authoritative run status. Journal JSONL is a separate record of activity. |
| Related history | Memory uses `MemoryRepository` (`memory.json`); `ArchiveRepository` owns archived history; usage is daily JSONL under `usage/`; the project profile and plan keep their own JSON. | The UI, health and usage summaries are projections. None is a substitute for a saved session or active lease. |

```text
Project registry record 1 -> project files + project data root
Project data root 1 -> many sessions, file checkpoints, daily event segments
Project/shared agent definitions -> live agents -> Runs (active ownership in memory)
Run -> saved session progress + events + optional Git review snapshot
Saved session progress -> guarded explicit continuation, not queue replay
```

## Restart evidence

The unchanged tree's `test/web/interrupted-resume.test.js` checks a synthetic interrupted active turn, a new server detecting it, stale-lock refusal preserving its checkpoint, and explicit guarded continuation from web and CLI. This fixture ran in the existing [reviewed audit checks](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044546228) on source commit `94bb7aa11961c2ba6ea00c5986603c574514f479`, which has exactly the same tree. The original [main P0](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50046708747) is also a separate full-suite baseline. The existing [run lifecycle contract](../contracts/run-lifecycle.md#leftover-project-run-lock) requires stopping and verifying all owners before a stale lock is removed. This is not automatic resume of all in-flight work or safe replay of unfinished effects.

## Migration, backup and restore

`SchemaVersion` recognizes historical formats; `ProjectMigration` and `DataRoot` handle legacy file copies into the resolved project data root and a completion marker. The unchanged `test/persistence/project-stores.test.js` was rerun locally, including the idempotent legacy-copy case. Whole JSON replacements use `AtomicFile`; JSONL streams are separate append paths. The lock fences cooperating writers, not a multi-store transaction. Existing file checkpoint rewind, saved-session continuation and archive operations restore specific artifacts. They do not form a coordinated, integrity-checked backup and restore of Project, Core, Worker and settings data. No such baseline command was found in the CLI, store inventory or run lifecycle contract. Preview-only catalog and task migration and backup are separate and do not alter this original product evidence.
