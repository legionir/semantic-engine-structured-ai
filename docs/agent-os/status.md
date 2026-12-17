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
| CORE-103 | Partial | Versioned validated durable package events with correlation ID; not yet end-to-end worker/Supervisor event propagation and retry. |
| CORE-104 | Partial | Versioned grant declaration and existing backend admin enforcement for text cards; no generic capability policy or audit for all access decisions. |
| CORE-105 | Open | General permissioned Storage API and app/project filesystem operation policy. |
| CORE-106 | Partial | Read-only versioned cards API, pagination, error contract, and tests; no complete HTTP mutation/idempotency or workspace service API. |
| AGT-201 | Partial | Private fixed validation Task with timestamps, attempts and lease; lacks generic Agent scope/Run associations, full histories and production schema. |
| AGT-202 | Partial | Atomic preview claims, bounded leases/heartbeat and retry; production writer concurrency and automatic lock recovery not established. |
| AGT-203 | Partial | One-shot trusted validation child, versioned IPC and crash test; no persistent Worker process or cross-platform sandbox. |
| AGT-204 | Open | Existing Supervisor/delegation left unchanged; offline submission is not a Supervisor dispatcher. |
| AGT-205 | Partial | Expired validation lease retries and stale replies rejected; no production task checkpoints, effect recovery, or hard-stop transaction recovery. |
| AGT-206 | Partial | Persisted due timestamp with deterministic clock tests; no nonpolling event wake subscriptions, adaptive policy, or daemon. |
| AGT-207 | Partial | Worker/Task/attempt identity and evidence-linked validation reply; no generic progress and changed-files reports, acceptance review, or blocked task state. |
| AGT-208 | Partial | Offline validation pause/resume/cancel with fencing; no Console/Supervisor or approval pipeline integration. |
| APP-301 | Partial | v1 manifest for four metadata types and no-dependency example; richer resources, declared lifecycle and executable runtime compatibility remain open. |
| APP-302 | Partial | Scoped persistent offline catalog, system card list in admin web; no general registry/web search or complete per-install history service. |
| APP-303 | Partial | Offline registration/version/rollback/remove audit, no start/stop/suspend lifecycle or recovery for executable apps. |
| APP-304 | Partial | Offline validate/register/remove and a static card launch; no archives, app artifacts, generalized package manager or execution lifecycle. |
| APP-305 | Partial | Zero-capability card allowlist and read-only backend auth; no host-operation broker, approval, grants or quota enforcement. |
| APP-306 | Partial | Text-only renderer, no external scripts or host operations; Linux/Windows generated-code isolation and resource controls remain open. |
| APP-307 | Partial | `OS.app.cards` plus installable declarative Welcome Card; no general SDK types, storage, events or host capability calls. |
| APP-308 | Partial | Catalog version ordering and one prior metadata version, rollback tested; no app data migrations or executable rollout transaction. |
| APP-309 | Open | No dynamic extension/service discovery or runtime dependency resolution. |
| DESK-401 | Implemented | Existing Home/Console plus new authenticated desktop route, wide and phone smoke, first app launch. |
| DESK-402 | Implemented for preview | Window geometry, drag/resize/focus/minimize/maximize/restore/close, keyboard control and mobile stacking; Chrome evidence. |
| DESK-403 | Partial | Window pin shortcuts can be added and removed independently of app closing; no dedicated sorted desktop icons or account-level shortcut repository. |
| DESK-404 | Partial | Open windows can focus/minimize/restore/close; pins are independent and built-in pins survive same-tab reload. |
| DESK-405 | Partial | Authorized project/built-in/card launcher search; broader registry, categories and disabled/version states missing. Card results are loaded a page at a time. |
| DESK-406 | Partial | Quick theme setting via existing browser preference; no Notification Center. |
| DESK-407 | Partial | Up to six virtual desktops, moving windows and returning windows from deleted desktops. Same-tab reload preserves built-in layouts only; no user-backed remote store. |
| WIDGET-501 | Open | Existing widgets left untouched in Home; no Desktop adapter/migration. |
| WIDGET-502 | Open | Widget manifest type exists, not conversion of live widgets/data sources. |
| SYS-501 | Open | Existing project file panel preserved and reachable through Console; no standard File Manager package. |
| SYS-502 | Open | Existing project terminal preserved and reachable through Console; no standard Terminal package. |
| SYS-503 | Open | No Editor or Notes with mediated storage. |
| SYS-504 | Open | No media/document viewers with mediated storage. |
| SYS-505 | Partial | Quick theme only; no independent settings or cross-runtime resource monitor. |
| PRJ-601 | Partial | Projects from the authorized list open desktop windows, with in-memory pins only; no persisted project shortcuts or deleted shortcut handling. |
| PRJ-602 | Partial | Independent per-project windows link to the preserved Console and load their own Recent activity; full Workspace tabs do not exist. |
| PRJ-603 | Open | No layered system/global/project/session settings resolver or new secret policy. |
| PRJ-604 | Partial | Read-only per-project counts and activity labels from the current authorized project state. No separate memory/task record view. |
| DEV-601 | Open | Existing Developer tools retained; no Developer packages. |
| OPS-701 | Partial | Existing headless service assets preserved. Linux real CLI start, stop, start, health and card data were fixture-tested. No real service-manager reboot, clean Linux distribution matrix or production health for the Worker. |
| OPS-702 | Open | Earlier exact-base Windows coverage is not branch or Windows deployment evidence. |
| OPS-703 | Open | Operator preview command with `doctor`; existing CLI remains. No package ownership claim, rename, global installer or publication. |
| OPS-704 | Partial | Checksummed non-overwriting private backup and fresh restore for preview stores, fixture-tested; not product settings/projects or encrypted backup. |
| OPS-705 | Partial | Preview caps and timeout; no VPS workload benchmark or cross-platform CPU/memory enforcement. |
| OPS-706 | Partial | Strict input and scoped admin API denials, no new executable app authority or capabilities; production security gates not represented as passed. |
| OPS-707 | Partial | Preview baseline, dev/ops and sample guide; no production Windows/deployment/runtime onboarding. |
| QA-001 | Partial | Targeted baseline and branch tests; full candidate CI and release gates unrun. |
| QA-002 | Partial | Live cards endpoint and stable inventory/fixture contracts; general write/API suite not implemented. |
| QA-003 | Partial | Local preview migration, subprocess recovery and backup tests; production persistence and full crash coverage open. |
| QA-004 | Partial | Benign direct auth/capability-denial fixtures, no arbitrary execution or host access; no deployment security claim. |
| QA-005 | Partial | Real Chrome wide and phone smoke, geometry, keyboard, auth, search and card rendering; no claim of full accessibility, perf or complete UI acceptance. |
| QA-006 | Open | Local Linux Node 22 only. A later matrix must test the exact candidate on Windows and other supported runtimes. |
| QA-007 | Partial | Preview contract and runbook updated; documentation for unimplemented product scope remains open. |
