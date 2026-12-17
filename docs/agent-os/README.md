# Agent OS preview

This branch is an incremental preview, not a production Agent OS release. The existing `structured-ai` home, CLI, project console, tool permissions and deployment entry points remain in place. See the [baseline](baseline.md) and [acceptance status](status.md).

## Desktop and a sample package

Open **Home > Menu > Desktop preview** after signing in, or navigate to `/desktop.html` on the existing console. Search the launcher by app or project name, or installed card ID. Search checks the authorized catalog before pagination, not just the cards on screen. Open projects in separate desktop overview windows, and use the taskbar to restore them. The project-window link opens that project's full Console. On wide screens use drag or arrow keys on the focused title to move, and drag or arrow keys on the resize control to resize. Shift uses larger steps. On phones windows stack and resize/maximize controls are hidden. The taskbar shows windows in the selected desktop. In a window, use **Pin to taskbar** to keep its shortcut after the window closes. **Manage pinned shortcuts** reorders or removes pins without closing or deleting the underlying item. Reopening a card or project pin checks current access and availability. If its target is gone or no longer accessible, the shortcut stays removable and does not reopen a stale window. Under **Virtual desktops**, add, switch, or move the active window. Removing a non-primary desktop moves its windows to Desktop 1. Built-in window layouts, pins and desktop choices survive reload in the same browser tab only. Project and installed-card identifiers/pins, and Notes text, are not written to browser storage. Theme uses the existing browser preference.

Open **Recent activity** in a project window to load that project's authorized snapshot, including counts for queued items, active runs and pending approvals. It lists only labels and timestamps for a few known event types, not task text, messages, or tool arguments. It does not install a new aggregation service or make any project changes. The window also shows the known current Git branch and can read that project's agent names and saved session titles. The agent directory route returns names only after the existing exact-project read check; profiles, instructions and capabilities are not returned. **Project memory summary** is admin-only and scoped to the selected project's data root; it returns category counts and last update only, never memory text, paths, or provenance details. The summary refuses memory files above 1 MiB and does not modify or migrate them. It is not per-project memory resource accounting. **Files preview** uses the existing Console file permission and setting. If allowed, browse folders, filter their current entries and preview small plain-text files and static PNG/JPEG images in the same project window. Image previews verify format/dimensions before rendering, allow zoom, and are limited to 1 MiB and four megapixels. It does not follow symlink entries or upload, download, alter or delete files; the authorized preview offers **Open full Files manager in Console** for existing full file operations.

For a local development preview, install with `npm ci --ignore-scripts`, then set aside a new private directory outside any project or shared workspace. The directory is an operator-owned data root, not an app-controlled path, and the server user needs read access. For example, in a POSIX shell:

```sh
store="$(mktemp -d)"
node bin/agent-os-catalog.js "$store" validate docs/agent-os/example-card.json
node bin/agent-os-catalog.js "$store" register docs/agent-os/example-card.json
node bin/agent-os-catalog.js "$store" list
AGENT_OS_DECLARATIVE_CATALOG="$store" npm run serve
```

Sign in as a Console admin. Open **Welcome Card** in the launcher's Installed cards section. Unset `AGENT_OS_DECLARATIVE_CATALOG` and restart to disable the optional web catalog without deleting data. Configure the equivalent environment variable in the service launcher on other systems; the new branch has not been validated on Windows.

A card's body is plain text. Neither `runtime.entry` nor text is a URL, command, module, HTML or host path. The launcher supports a zero-capability system `text-card` and a system `service-card` granted access to a matching static service. Other manifests remain offline metadata. The cards route is GET-only and uses the existing Console admin authority; it does not add any new grant or register an app from the browser.

The **Widgets** window adapts the existing dashboard store without moving or editing any widget. Text widgets display directly; request data explicitly with **Load values**. It calls the existing same-origin Dashboard API, preserving its source policy and filtering. The window does not subscribe, poll, or fetch sources automatically; widget management stays on Home. The optional `node bin/agent-os-catalog.js DIRECTORY import-widget WIDGET.json [--version VERSION]` copies a local static text-block definition into a `widget` package with the same title, text, section and order metadata. It leaves the original file in place and marks the imported copy as a separate launcher item. Linked or data-source widgets are refused without copying any external target or credential. Updates require a higher version.

The **Notifications** window reads recent events for one selected accessible project, deduplicates matching recent entries, and links to that project. The Desktop uses a read-only projection of exact-project status, counts and recent event metadata. The projection leaves out task text, sessions, tool arguments, paths and other project data. It does not subscribe, acknowledge approvals, or retain new project history. An actor is shown only when the source event names the requesting agent. Console administrators can also open **System package history** to read the latest 20 system-scoped entries from the existing durable catalog, including time, actor, package ID/version and source. A current launchable package can be found in the launcher; the history does not open, install, remove or change it. Project/user-scope package events are not shown.

The **System** window shows a read-only console health summary for the current session's visible projects. The admin-only **Global settings and Core process** section fetches a point-in-time snapshot on request. It shows web-server process RSS, used heap and uptime, plus three numeric settings (`MAX_ITERATIONS`, `MAX_RUN_MS`, `RUN_HISTORY_LIMIT`) from the current runtime store. Actual sources are System default, Environment, or Console override, in increasing precedence. This is a read-only global view: it does not show secret or path values, change settings, or invent project/session overrides. Separately, **Local validation Worker records** reads a maximum of ten system-scoped validation tasks from the same configured preview catalog directory, with status counts and latest attempt checkpoint/measurement summaries. This is on demand, not proof a Worker service is currently running or a read of a Worker pointed at a different directory. It does not expose manifests, lease tokens, digests or action controls.

The **Terminal** app is a handoff to the existing Console terminal. It checks the original admin control and enable flag, then lets an authorized operator choose the project. Merely opening the Desktop app does not start or attach a shell. Following **Open terminal in Console** runs the same first-party Console behavior as its existing Terminal button, which can start a shell under its original controls.

A project's **Tracked Console jobs** panel lists up to 20 of its latest jobs in the existing Console job tracker. It shows the job ID and status under the same project read permission as the Console. It does not show job prompts, errors, run IDs or other projects' jobs, and it does not create, restart or cancel work. These are not the separate local validation Worker jobs.

### Media preview

In a project's **Files preview**, a readable text file offers **Open this file in the Console editor**, in a separate tab. The existing editor opens that exact project and path in View mode. Use Edit and Save in the Console; the Desktop preview makes no write. Existing access, binary/size checks, unsaved-edit protection, and change-on-disk prompts still apply.

Use the normal Console file-manager permission to open PNG and JPEG up to 1 MiB listen to WAV up to 2 MiB, or play a video-only VP8 WebM up to 4 MiB. Video is limited to 1280 × 720, three minutes, and browsers with a VP8/WebM decoder. MP4, other codecs, WebM audio and PDF rendering are not supported. Images are limited to 4096 pixels on either side and four megapixels overall. The audio player accepts ordinary RIFF/WAVE with one format chunk, one data chunk, 16-bit PCM, one or two channels, and 8–48 kHz sampling. Compressed WAV, metadata chunks and other audio formats are not supported. Browser controls provide play, pause, seek and volume. Playback does not start on open, pauses when the project window is hidden, and releases the media when you leave the preview. The Desktop accepts no media URL: it reads bytes from the same authorized project download route, with a local size limit and a browser-only media object. Use the existing Console for other file types or larger files.

### A bounded, reusable text service

The static service contract supports exactly `os.service.text.read`. A system-scoped, data-only `text-service` provider declares its bounded text. A system-scoped `service-card` requesting that one capability and naming that one provider starts with no grant. Install both example manifests, then explicitly grant the consumer:

```sh
node bin/agent-os-catalog.js "$store" register docs/agent-os/example-service.json
node bin/agent-os-catalog.js "$store" register docs/agent-os/example-service-card.json
node bin/agent-os-catalog.js "$store" grant-service docs/agent-os/example-service-card.json
```

Reload Desktop as a Console admin. The browser receives projected card text, not the raw service record, and it cannot choose another service, change scopes, execute any provider, or make a network/host call through the broker. The grant is bound to the exact installed manifests and persisted/audited; removing, disabling or updating either party drops it, and rollback does not revive it. `revoke-service` can revoke it explicitly. This feature does not provide general service/extension execution or host capabilities.

### API and events

`GET /api/agent-os/v1/cards?offset=0&limit=20` is available when the server process is configured above. The default limit is 20, maximum 50. A success returns `{schemaVersion: 1, cards: [{id, name, version, body, status}], nextOffset, notesEnabled}`, where `nextOffset` is null at the end. The browser SDK module `web/public/desktop/sdk.js` exposes `OS.app.cards(offset)` through the existing authenticated transport. This contract is read-only, uses `Cache-Control: no-store`, and does not provide runtime storage or general internal API access.

The existing console returns 401 when there is no authenticated session. This route adds structured `{schemaVersion, code, error}` responses for `403 OS_CATALOG_FORBIDDEN`, `404 OS_CATALOG_DISABLED`, `400 OS_INVALID_PAGE`, and `503 OS_CATALOG_UNAVAILABLE`. The error text does not include paths or underlying data. Offset pagination is a view of the current catalog, not a snapshot across changes.

The opt-in offline catalog uses `os.package.registered.v1`, `os.package.updated.v1`, `os.package.rolled-back.v1`, `os.package.enabled.v1`, `os.package.disabled.v1`, `os.package.service-granted.v1`, `os.package.service-revoked.v1`, and `os.package.removed.v1`. Each has version, unique event ID, actor label, timestamp, correlation ID, scope, and package ID/version payload. Events and state commit in the same file. They are not automatically published to the existing EventBus or routed to external services. Audit records for catalog data should be treated as private. Authorization for reads stays with the Console; registering or editing the offline root requires the operator's normal OS permissions. Disabled cards have a label but no body in launcher responses. Reload Desktop after changing catalog state.

### Optional operator Notes

Set `AGENT_OS_ENABLE_NOTES=1` along with `AGENT_OS_DECLARATIVE_CATALOG` pointing at an existing private directory writable by the server. Restart to enable **Notes** for Console administrators. This is one shared note for admins of that console, not a separate note for each person or project. Do not use it to store secrets. The option is off by default and never gives cards or project-scoped users access to note storage. The browser keeps unsaved edits in the window only and does not save automatically. Closing a dirty note asks before discarding it; switching desktops or minimizing it does not discard the draft.

`GET /api/agent-os/v1/notes` returns `{schemaVersion: 1, revision, text, updatedAt}`. `PUT` accepts only `application/json` with `{revision, text}`. The maximum note text size is 16 KiB of UTF-8; line breaks are normalized to LF. Writes use an expected revision and an atomic file replacement. A stale `PUT` receives `409 OS_NOTES_CONFLICT` without overwriting either version; the browser keeps the draft. An unchanged current note returns the previous revision. Requests with no auth get 401; scoped tokens get `403 OS_NOTES_FORBIDDEN`. The trusted operator API exposes only this one note: clients do not supply paths, package identifiers, or host permissions. This does not implement the general application storage broker or project file editing.

### Catalog and one-shot Worker

For operator-only preview operations run `node bin/agent-os-catalog.js DIRECTORY COMMAND [ARG]`. `register` records validated metadata and accepts new versions for an existing package of the same type/scope. Registering the identical current manifest is idempotent. `enable`, `disable`, `rollback` and `remove` take a manifest identifying the expected current version. `status` reports active versions and installation state. Disabling does not delete data, and the flag survives updates and rollbacks; rollback retains one prior version; removal preserves the audit and does not remove other user data. The catalog caps the complete store at 4 MiB including audit. The version 0 import shape is `{"schemaVersion":0,"manifests":[...]}` for a preview catalog only. An ordinary successful mutation writes v1; legacy product stores are not imported, renamed, or deleted. Invalid or future data halts updates without overwriting the file.

`doctor` checks whether the preview stores can be read and reports schema versions, a lock indicator and counts without opening a network connection or showing manifest contents. It is not a whole-service readiness check.

The trusted Worker preview only validates a package manifest. It **does not** dispatch arbitrary agent/provider/tool work, run a package, run a script, or manage the production scheduler. `work-once` claims at most one due item, validates over versioned IPC with a child that receives no root, catalog credentials, shell command or normal parent environment, and checks the reply plus clean exit before recording completion. A child process is not a sandbox. A standalone daemon is available by explicit private CLI invocation; it is not started by the Console or installed as a host service. There is no generic wake subscription or new external service.

```sh
node bin/agent-os-catalog.js "$store" queue-validation docs/agent-os/example-card.json
node bin/agent-os-catalog.js "$store" work-once
node bin/agent-os-catalog.js "$store" tasks
```

The preview queue now uses schema v2. Older v1 files are read without rewriting them; the next successful change writes v2. It preserves old task IDs and recorded status, represents earlier attempts as a count rather than reconstructing details it never stored, and leaves the start time unknown when migrating an existing lease. Only trusted operator access to the store remains supported. New completed attempts may include validation wall time and CPU time for the validate-and-hash step, plus a single Worker RSS sample taken immediately after it. These are optional diagnostic fields, not completion criteria, process limits, startup cost or peak memory. Old tasks remain readable without measurements.

`queue-validation` also accepts `--priority 0..3`, `--ready-at-ms` (UTC epoch milliseconds), and `--request-id` for exact retries of a submission. Use `--hold-for-review true` to keep the benign job blocked. The local operator can use `approve-review TASK_ID` to release it or `refuse-review TASK_ID` to cancel it; the decision and time are persisted. Normal `resume` and `wake` cannot bypass that hold. This is not the production run ApprovalManager or a grant of new tool authority. `wake TASK_ID EVENT_ID` is a manual local event input for future queued tasks. It records the first accepted wake, never starts the job itself, and cannot skip a retry delay. A standalone local validation daemon can notice this stored update. There is no webhook or production run dispatch.

A child reports the exact task/attempt and SHA-256 of the validated manifest. After a clean exit and a matching reply, the owner records a checkpoint under its current lease, then finalizes the task. If the controller dies between those writes, a later `work-once` can finalize the checkpoint after the lease expires without running validation again. This is safe because validation is pure. `tasks` lists the attempt timeline without exposing lease tokens.

Run `node bin/agent-os-catalog.js DIRECTORY worker` to keep a trusted, one-at-a-time manifest validator alive. It observes changes to the private queue file when the platform supports it, rechecks persisted due/lease times at least every five seconds while idle, and falls back to those checks if file notifications are unavailable. SIGINT/SIGTERM stop future claims and let the bounded active validation finish on Linux. A process-abandoned lease is recovered by a later owner; an abandoned filesystem transaction lock still requires the manual stop-and-inspect procedure. The daemon neither carries server secrets nor executes anything from manifests.

Use `pause TASK_ID`, `resume TASK_ID` or `cancel TASK_ID` for that offline queue. A lease expires after 10 seconds and stale results cannot change a reassigned or cancelled task. A later driver invocation detects an expired lease and schedules a bounded backoff. The child deadline is 2.5 seconds; tasks retry at most four attempts (500 ms initial exponential backoff) before stopping. The store is capped at 200 entries and 1 MiB; there is no automatic pruning. Catalog mutations and queue claims coordinate via the existing process lock. If a command reports a live `RUN_LOCKED`, wait and retry the operator command. For an abandoned lock, stop all processes using the private store and confirm that none still own it before following [the existing lock recovery procedure](../contracts/run-lifecycle.md#leftover-project-run-lock). A lost controller is not evidence of an expired lease until the clock and persisted state confirm it. Use a local filesystem that supports hard links and atomic rename; don't share the store between hosts.

### Preview backup and restore

`backup FILE.agent-os-backup.json` captures only the preview catalog, manifest queue and operator note, with a version and SHA-256 checksum. It refuses active leases and will not overwrite an existing backup. It does not capture system data, projects, secrets, settings or app contents elsewhere. Checksum is for corruption detection, not proof that someone else authored a safe backup. Keep backup files private; the export is not encrypted.

`node bin/agent-os-catalog.js PARENT restore FILE.agent-os-backup.json` checks checksum and the preview stores before writing. It returns a fresh directory under an existing operator-owned `PARENT`. Use only the returned restored directory, after a successful command, and keep the original until you verify the new store. A `.restore-in-progress` marker makes preview readers/writers refuse a half-created directory left by an interrupted restore. Do not remove that marker to make the partial copy usable; restore again to a fresh directory. This does not switch a running service or restore data over an existing store.

### Linux service preview and measurements

`deploy/agent-os-validation-worker.service` is an optional example for Linux systemd. It expects an existing `structured-ai` service identity and a separate, private operator-created catalog directory. It does not read the Console's credential environment file, uses a private network namespace with Unix-domain sockets only, and can write only the chosen data area. Adapt the paths and test it on the intended host before enabling it. These controls apply to the trusted validator process only; they are not a general app sandbox. The unit was syntax-checked locally with `systemd-analyze verify`, not installed or started as a service.

`bash ci/test-network.sh node ci/agent-os-benchmark.js` measures a local corpus of 16 pure validation tasks, including claim, checkpoint and finalize. A fixture run on Linux Node 22.24.0 completed all 16; validation wall time was about 156 ms p50 / 164 ms p95, and sampled driver RSS was about 69 MiB. These figures include child startup in wall time but exclude child memory. They are not production limits, a reference-VPS budget, or a release gate.

### Validation

```sh
bash ci/test-network.sh node ci/run-tests.js --only agent-os/
# Same existing Chrome and puppeteer-core job setup as P0.
AGENT_ENV_FILE=none node ci/visual/agent-os-spot.js
```

The candidate uses temporary fixtures, with no project/account data or report credentials. The local headless smoke starts the real CLI on loopback twice and verifies the existing health route and persisted card data. The production service manager, full CI, signed Webhook timestamp/delivery changes, and Windows resource isolation remain separate work.

For staging, checks and rollback, see the [preview release checklist](release-checklist.md).
