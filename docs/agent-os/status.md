# Submitted plan: acceptance status

This is the per-item status for the local preview branch. **Implemented** refers to the stated preview criterion; it does not mean the plan's production Definition of Done or remote CI was met. **Partial** has a checked-in slice with acceptance criteria still open. **Open** has no matching implementation on this branch. No remote branch, PR, release, configuration or deployment was changed.

| Item | Status | Evidence / criteria still open |
| --- | --- | --- |
| BASE-001 | Implemented | [Exact baseline and command evidence](baseline.md). Local target Linux/Node 22 only. |
| BASE-002 | Implemented | Static request, authorization, existing asynchronous HTTP and inline delegation flows documented in baseline. |
| BASE-003 | Partial | Persistence inventory and restart/lock evidence; no full-service restart or restore run. |
| BASE-004 | Partial | Historical exact-base CI and targeted baseline; no full new run of each matrix, Docker, or live provider workflow. |
| BASE-005 | Implemented | Accepted for preview vs proposed production decisions recorded. |
| CORE-101 | Partial | Versioned manifest, scope, window, shortcut, workspace, grant and lifecycle shapes; no general transition or runtime API. |
| CORE-102 | Partial | Private preview snapshot migration v0 to v1, tested nondestructively; no product store migration or new centralized DB. |
| CORE-103 | Partial | Versioned durable package events with correlation ID, validated and projected to an admin-only system package history. No end-to-end Worker/Supervisor correlations or listener retry. |
| CORE-104 | Partial | Versioned declarations, existing admin auth, explicit default-deny static-service grant and audited grant/revoke. No generic capability catalog/approval or end-to-end decision audit. |
| CORE-105 | Partial | A fixed operator-only Notes store with no client-supplied paths. General permissioned app/project file operations remain open. |
| CORE-106 | Partial | Versioned preview endpoints, bounded queries/projections, Notes compare-and-save contract, and live API fixtures (see [API contract](api.md)). No general runtime or Workspace mutation API. |
| AGT-201 | Partial | Private v2 validation Task with scope, timestamp, priority, durable attempt histories and leases. v1 migration tested; generic Agent/Run linkage and production schema remain open. |
| AGT-202 | Partial | Atomic preview claims tested with two competing processes, priority order, bounded leases/heartbeat and retry; production contention and automatic lock recovery not established. |
| AGT-203 | Partial | One-shot or standalone trusted validation driver, versioned IPC, timeout and crash tests. Daemon start/stop verified locally on Linux; no general Worker or cross-platform sandbox. |
| AGT-204 | Partial | Opt-in aggregate observation of existing Console admission, with no request content, external surface, changed execution authority, or dispatch. Production Supervisor migration and recovery remain open. |
| AGT-205 | Partial | Expired attempts without proof retry; a verified checkpoint recovers after abrupt controller stop without repeating validation. Actual subprocess interruption before/after queue rename preserved one complete snapshot and required the existing safe manual lock handling. No generic production-effect recovery. |
| AGT-206 | Partial | Persisted due timestamp, deduplicated manual wake and local file-change detection with a bounded fallback; no adaptive product policy or external event subscriptions. |
| AGT-207 | Partial | Worker/Task/attempt IDs and a checkpoint of verified manifest digest required for completion; validated optional CPU, wall time and RSS evidence for the pure local validator. Review-held tasks retain a blocked state and decision. No generic changed-files reporting or production approvals. |
| AGT-208 | Partial | Offline validation pause/resume/cancel with fencing and opt-in durable review hold/approval/refusal; no integration with the production ApprovalManager or Supervisor. |
| APP-301 | Partial | v1 manifest for four metadata types and no-dependency example; richer resources, declared lifecycle and executable runtime compatibility remain open. |
| APP-302 | Partial | Scoped persistent offline catalog, global search across authorized system cards, and admin-read-only system catalog history. No general registry or user/project package browsing. |
| APP-303 | Partial | Audited registration/version/enable/disable/rollback/remove for the metadata catalog; no server start/stop/suspend of executable apps. |
| APP-304 | Partial | Offline validate/register/remove and a static card launch; no archives, app artifacts, generalized package manager or execution lifecycle. |
| APP-305 | Partial | Catalog-only static-service read broker with exact grant validation, revocation and denied projection, plus admin-only Notes. No generic app/host operations or general approval broker. |
| APP-306 | Partial | Text-only renderer, no external scripts or host operations; Linux/Windows generated-code isolation and resource controls remain open. |
| APP-307 | Partial | `OS.app.cards` and trusted shell `OS.notes`, installable Welcome Card; no third-party app SDK/types or general broker services. |
| APP-308 | Partial | Catalog version ordering and one prior metadata version, rollback tested; no app data migrations or executable rollout transaction. |
| APP-309 | Partial | Reusable installed, data-only static text provider and one explicit consumer capability. No dynamic extension execution or hosted services. |
| DESK-401 | Implemented | Existing Home/Console plus new authenticated desktop route, wide and phone smoke, first app launch. |
| DESK-402 | Implemented for preview | Window geometry, drag/resize/focus/minimize/maximize/restore/close, keyboard control and mobile stacking; Chrome evidence. |
| DESK-403 | Partial | Pin shortcuts can be created, reordered and removed independently of app closing. Known built-in pin order survives same-tab reload; Cards/project pins re-check target availability and keep an unavailable shortcut removable. Authorized opt-in single-owner layouts retain ordered pins across restart, while scoped tokens keep only the same-tab preview. No multi-user private persistence. |
| DESK-404 | Partial | Open windows can focus/minimize/restore/close; pins are independent and built-in pins survive same-tab reload. |
| DESK-405 | Partial | Authorized project/built-in/card search and disabled card state; server-side search spans all admin-visible card/widget rows by title or ID before pagination. General runtime compatibility and registry categories remain open. |
| DESK-406 | Partial | Quick theme, scoped recent project notices and admin-only persisted system package history with source, actor, date and launcher handoff. No cross-project live alerts, general Worker events, or personal history. |
| DESK-407 | Partial | Up to six virtual desktops, moving windows and returning windows from deleted desktops. Same-tab fallback remains built-in only. Opt-in single-owner private layout uses owner password sessions, with atomic versioned save, optional sign-in restore, Notes draft protection and exact-case fixtures. Shared/scoped tokens never supply the owner; no multi-user identity or shared substitute. |
| WIDGET-501 | Partial | Read-only adapter for existing widget definitions, text, and explicit value loading under the original source policy; no live polling, edits or migration. |
| WIDGET-502 | Partial | Explicit non-destructive text widget conversion to a versioned package, with dynamic and linked widgets left on Home. No permissioned data-source migration. |
| SYS-501 | Partial | Read-only per-project folder browse/filter/plain-text preview under existing Console file authorization. There is an exact-project handoff to the unmodified Files manager; no standalone write/upload/trash package. |
| SYS-502 | Partial | Desktop Terminal app offers an admin-gated explicit project handoff to the unmodified Console terminal. Same permission, enable flag and sandbox; no embedded Terminal session. |
| SYS-503 | Partial | Optional operator Notes with draft, stale-write and close protection, plus exact-project text file handoff to the existing Console editor (View first, Save explicitly). No independent Desktop file-write API. |
| SYS-504 | Partial | Read-only PNG/JPEG viewer with zoom and bounded PCM WAV and video-only VP8 WebM playback/seek inside the authorized file preview. No PDF renderer, other codecs, or dedicated external app runtime. |
| SYS-505 | Partial | Quick theme, scoped console health, admin-only Core RSS/heap/uptime and allowlisted numeric global settings with actual provenance. The separate optional validation snapshot reports bounded local Worker samples and task status. No project settings editor or live production Worker resource monitor. |
| PRJ-601 | Partial | Projects from the authorized list open desktop windows, with in-memory pins only; Project shortcuts persist for the opt-in single owner. Removed/disabled/unavailable targets do not reopen, and the shortcut remains removable. No multi-user identity mapping or shared project persistence. |
| PRJ-602 | Partial | Independent per-project windows link to the preserved Console and load their own Recent activity via an exact-project minimal summary, Files preview, agent directory, tracked Console jobs and saved sessions. No full Workspace app or write controls. |
| PRJ-603 | Partial | Admin diagnostics expose three existing numeric settings with actual source (`default`, `environment`, `override`). No new project/session precedence or secret handling policy. |
| PRJ-604 | Partial | Read-only per-project activity labels, queue/run counts, agent names, exact-project tracked Console job statuses and saved sessions, plus bounded admin-only memory category counts. No memory item/task record editing or per-project memory resource measurement. |
| DEV-601 | Partial | Existing Developer tools retained; read-only per-project branch and agent listings. No individual Git/API/Database/Tests/Docs packages. |
| OPS-701 | Partial | Existing headless service assets preserved. Linux real CLI start, stop, start, health and card data were fixture-tested. Optional systemd Worker unit syntax-checked; no real service-manager reboot, clean distribution matrix or production health integration. |
| OPS-702 | Open | Earlier exact-base Windows coverage is not branch or Windows deployment evidence. |
| OPS-703 | Partial | Operator preview commands with `doctor`; existing CLI and private package unchanged. Offline pack-list review completed; no package-name ownership claim, publishable distribution, global install or publication. |
| OPS-704 | Partial | Checksummed private backup, fresh restore, and rejection of partial restores for preview catalog, validation queue and Notes, fixture-tested; not product settings/projects or encrypted backup. |
| OPS-705 | Partial | Preview caps and deadline, a local 16-job corpus and separate single-sample Worker RSS/validation CPU. No reference VPS benchmark, child peak measurement or cross-platform resource enforcement. |
| OPS-706 | Partial | Strict input and scoped admin API denials, no new executable app authority or capabilities; production security gates not represented as passed. |
| OPS-707 | Partial | Preview baseline, dev/ops, sample guide, and staging/rollback checklist; no production Windows/deployment/runtime onboarding. |
| QA-001 | Partial | Targeted baseline and branch tests; full candidate CI and release gates unrun. |
| QA-002 | Partial | Live previews, scope denial, optimistic Notes writes, exact-project job/activity/memory and registry projections are covered by scoped fixtures; generic app/workspace API not implemented. |
| QA-003 | Partial | Local preview migration, subprocess lease/checkpoint and transaction-boundary crash tests, and private backup recovery; production persistence and any host/power-loss claims remain open. |
| QA-004 | Partial | Benign direct auth/capability-denial fixtures and no arbitrary code or client-directed paths; no deployment security claim. |
| QA-005 | Partial | Real Chrome wide and phone smoke plus Desktop launcher/System and restored owner layout axe checks in both themes and 200% text at 360 px. Geometry, keyboard, auth, search, Notes, widgets and project previews sampled; no full accessibility, perf or UI acceptance claim. |
| QA-006 | Partial | Linux contract suite tested across Node 20, 22 and 24. Windows, Docker and the full CI matrix are still unverified for the candidate. |
| QA-007 | Partial | Preview contract and runbook updated; documentation for unimplemented product scope remains open. |

## Local candidate evidence

- Earlier local checkpoints passed the Linux contract group with Node 20.20.2, 22.24.0 and 24.24.0 using the repository's loopback-only test namespace and official checksum-checked binaries. Node 22 also passed CI checks, persistence, runs, events, five direct web suites and all 31 UI files after an in-window Notes confirmation replaced the browser confirm call. See the handoff evidence for counts on the exact candidate; a checkpoint does not prove subsequent changes.
- Real headless Chrome at desktop and phone sizes passed sign-in and scoped visibility, card installation/launch, Notes saves and unsaved-state protection, legacy widget text and on-demand loopback data, separate project activity and file previews, window geometry, keyboard access, taskbar, pins, virtual desktops and same-tab restoration. The usual P0 Chrome job is wired to run the new spot check when the branch reaches CI; no remote job was run for this branch.
- The headless CLI process starts, serves health, reads a persisted card, stops, and starts again against the same throwaway fixtures. Two competing subprocesses did not claim the same task; after they were stopped, an expired validation lease was recovered. The separate Worker crash test did not mark the job complete. This is not systemd, Windows, a production database or unrestricted agent dispatch evidence.

## Remaining release decisions

A production Supervisor cutover depends on preserving current grants, approval and run semantics, and on an agreed durable backend/recovery model. The preview has not moved the existing Supervisor or granted any new tool authority. External callbacks, cloud services, and package publication were not enabled. Executable apps need an explicit platform isolation design and separate Linux/Windows proof; making desktop data available through a child process or a privileged console session does not supply that boundary. The installed sample cards and service have no executable code. V1 uses one owner per installation for opt-in layout only. Decide a separate identity/permission model before adding multi-user storage or broader app capabilities. New Windows, Docker, full CI, coverage, browser performance, and release claims require execution on the exact later branch, not on the previously merged base.
