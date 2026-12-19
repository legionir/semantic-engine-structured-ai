# Preview API contract

These routes are additive. The existing Console routes and cookie or scoped session authentication remain the source of authority. Responses do not use a browser cache. A missing Console session gets HTTP 401. An authenticated session without the stated access gets HTTP 403. A nonexistent exact project returns 404 where the caller is authorized to query that project. The browser does not turn a missing project into a global or default project lookup.

## Machine-readable v1 contract

[HttpContract.js](../../agent/os/HttpContract.js) is a data-only registry with a JSON Schema draft-07 request/success/error shape for every shipped method/path and the separate tagged project Worker view. It names each operation's access boundary, allowed paging fields where applicable, the write content type and revision replay rule. The JSON Schemas describe normalized query values, not the raw query string. They are checked by fixtures, not used as a second authorizer. Backend checks still enforce byte limits, unique window IDs, membership in a submitted layout, duplicate query rejection, and exact project identity. Existing authentication, origin checks and rate limits can reject a request before it reaches the handler; those responses retain the existing Console envelope (`middlewareErrors`).

From a checkout, export the shapes without starting the server:

```sh
node -p 'JSON.stringify(require("./agent/os/HttpContract"), null, 2)'
```

`GET`s here do not mutate state. Both `PUT`s compare the submitted revision with the current one: a stale replay is refused; resubmitting unchanged data with the current revision leaves the revision unchanged. Keep the existing Console API available during migration. An incompatible future contract needs a new version, a documented migration window with both versions available where practical, and fixtures for the old and new behavior before retiring anything. This inventory does not describe proposed production runtime or Workspace mutation operations that are not available yet.

## Operator routes

The paths below start with `/api/agent-os/v1/` and require the existing Console administrator check. Successful responses include `schemaVersion: 1`. `system`, `core-resource-status` and `owner-desktop` do not require the optional catalog directory. The request cannot choose a store. `notes` additionally requires `AGENT_OS_ENABLE_NOTES=1`.

| Method and path | Response and bounds |
| --- | --- |
| `GET cards` | `cards`, `nextOffset`, `notesEnabled`. Only eligible system-scoped display cards and static widgets. `offset` defaults to 0, range 0–999999. `limit` defaults to 20, range 1–50. Optional `q` is a case-insensitive title or ID substring up to 100 characters. Filtering is before paging. A matching exact ID takes priority; `nextOffset: null` means no later page. Disabled or ungranted cards contain no body. |
| `GET package-history` | `events`, `truncated`. Up to 20 newest appended events in the existing system catalog, with event ID/name, time, actual actor label, source, package ID/version, and whether it can be found in the launcher. Does not send full manifests, correlation IDs or other scopes. |
| `GET system` | `settings`, `core`. Three allowlisted numeric values with actual provenance (`default`, `environment`, `override`) and the current web-server process RSS, heap in use, and uptime. No other settings, secret values or Worker measurements. |
| `GET core-resource-status` | One on-demand `core-web` process snapshot: sample time, RSS, uptime, V8 heap used/limit, a heap level (`watch` at 75%, `high` at 90%), and cumulative user/system CPU microseconds. No query strings, Worker, host telemetry, reset, polling or enforcement. |
| `GET validation-status` | `kind`, `counts`, `tasks`, `truncated`, `daemonObservation`. Counts plus up to 10 latest updated system-scoped records from the local manifest-validation store. `daemonObservation` is `{state, lastCheckedAt}` for the same directory: `recent` (up to 45 seconds), `stale`, `not-reported` or `unavailable`. `lastCheckedAt` is Unix milliseconds or null. It is a last-check timestamp, not liveness. No manifest, process ID, worker observation identity, exact lease token, checkpoint digest, or other-scoped records. Optional numeric attempt diagnostics are single samples, not limits. |
| `GET notes` | `revision`, `text`, `updatedAt` for the optional shared operator note. The initial note is empty, revision 0. |
| `PUT notes` | Request is JSON `{revision, text}`, no file path or other scope. Text is capped at 16 KiB of UTF-8 and normalized to LF. A compare-and-save returns the new note. Repeating the unchanged text against its current revision is a no-op; a stale revision gets 409 and preserves both the stored note and unsaved client draft. |

The preview handlers use `{schemaVersion: 1, code, error}` for their errors. An unauthenticated request can be refused with the existing Console authentication envelope before it reaches a handler. Cards reject invalid paging or search with `OS_INVALID_PAGE` or `OS_INVALID_SEARCH` (HTTP 400). Disabled Store/Notes return 404. Invalid, busy or stale Notes writes use the documented 400/409/413/415 errors (`OS_NOTES_INVALID`, `OS_NOTES_BUSY`, `OS_NOTES_CONFLICT`, `OS_NOTES_TOO_LARGE`, `OS_NOTES_UNSUPPORTED_MEDIA`). Unreadable or partially restored preview data fails closed; the read route returns a generic 503 without the host path or original contents. Project routes retain the Console's error envelopes for existing permission/absence checks.

## Single-owner Desktop

`GET /api/agent-os/v1/owner-desktop` requires a live password-issued Console session in password-required mode and `AGENT_OS_ENABLE_OWNER_DESKTOP=1`. Master bearer tokens and scoped tokens cannot call it. It accepts no query, returns private no-store `{schemaVersion: 1, revision, updatedAt, layout, restoreOnSignIn, targets}`, and never accepts a storage path, intended person ID, or alternate user input. Revision 0 means no saved layout and automatic restore disabled. `targets` projects and cards are current, authorized matches for saved references, not saved content or delegated permissions. Removed or disabled targets cannot be reopened from saved data alone.

`PUT` compares `{revision, layout, restoreOnSignIn}`; `layout` contains `spaces`, `selected`, `windows` and `pins` with strict identifier/bounds, count and size checks. An Activity resource target is `resource:project-activity:<project-id>`; it uses the existing exact-project read gate and resolves through `targets.projects`. No client-supplied URL or file path is a valid target. No layout titles, contents, Notes or credentials are persisted. The current revision is returned after a safe save. A stale save gets 409 `OS_OWNER_DESKTOP_CONFLICT`; clients retain their current layout and must explicitly decide whether to restore the newer snapshot or save again. Disabled, corrupt, or unavailable storage is distinct from an empty layout.

## Private Desktop appearance

These v1 routes require `AGENT_OS_ENABLE_DESKTOP_THEMES=1` and a live Console password session, not a bearer token. Project paths additionally require read access to the exact registered project. These operations do not read or write application state, layout, or grants. See the [local theme pilot](desktop-themes.md) for validation, admission and withdrawal.

| Method and path (under `/api/agent-os/v1/`) | Result |
| --- | --- |
| `GET appearance/desktop` | Private appearance revision, eligible catalog metadata, current exact Desktop selection or fallback and rollback availability. |
| `GET appearance/project/:projectId` | Same shape for one project pane, including whether it inherits the Desktop or uses built-in. |
| `POST appearance/desktop/preview` | Validates `{revision, action, bundle, overrides}`. `activate` names an exact admitted digest and typed per-mode overrides; `rollback` sets bundle and overrides to null. Returns a transient, password-session-bound preview ticket and verified resources. No persistent change. |
| `POST appearance/project/:projectId/preview` | Same preview, bound to one exact project. |
| `PUT appearance/desktop` | Compare-and-save `{revision, action, ticket}`. `commit` consumes the preview ticket. `builtin` uses built-in in this scope; `reset` clears active themes for Desktop and all project panes. Both use a null ticket. |
| `PUT appearance/project/:projectId` | Compare-and-save for one project pane. `commit` consumes its ticket. `inherit` or `builtin` uses a null ticket. |
| `GET appearance/desktop/files/:bundle/:effective/:file` | Exact verified CSS or a declared PNG/WOFF2 used by the current selection or a live preview in the requesting session. |
| `GET appearance/project/:projectId/files/:bundle/:effective/:file` | Same resource types, gated by the exact project and its current selection or preview. |

All JSON successes are tagged `schemaVersion: 1`. File responses are `private, no-store` and `nosniff`, with an exact media type and same-origin resource policy. Unknown scopes and unselected resources are refused. The server rechecks the reviewed bytes, effective digest, owner session and project scope at commit. A changed revision or expired preview gets 409, requiring another preview. Web endpoints do not accept bundle uploads, local paths, or query arguments. A `.aostheme` file and its review enter the private catalog only through the local owner/operator CLI; its import review record is not included in these responses.

## Exact-project views

Each workspace window fixes its project ID at launch. Its existing Files, Agents, Tasks, Activity, Sessions and Memory requests use that ID, independent of the active Desktop window. Closing a workspace cancels its in-flight panel requests and cleans up file previews. Git shows the branch returned by the existing project list. Its optional read-only Console handoff uses the existing admin `GET /api/snapshots` and `GET /api/snapshots/:runId` with `projectId` and `recordedOnly=1`. This mode requires one exact registered project at the Git root, excludes unfinished snapshots, and does not return the workspace root. The list returns only runs with both recorded refs. A missing project or run returns `404`, an unfinished or nested selection returns `409`, and duplicate or invalid mode values, or a missing, duplicate or malformed project selection, return `400` when the recorded mode is requested. A folder without Git returns the existing empty list with `git: false`. A snapshot that disappeared after it was listed cannot fall back to a live diff. Git transports are disabled for these reads; no working-tree snapshots, writes, or new routes are added. The full Console Changes tool is unchanged. Overview, Plan, Agent Runs, Sessions, Events, Memory and Settings links use the existing `/projects/:projectId?tab=…` Console route. Full file actions still use the existing Console Files manager; all operations retain their existing authorization and APIs.

All paths below start with `/api/projects/:projectId/`. There is no all-project endpoint for these projections. Success includes `schemaVersion: 1` and `project_id`.

| Read | Required access | Fields |
| --- | --- | --- |
| `configuration-summary` | Console admin and exact registered project | `{schemaVersion: 1, project_id, settings}`. Five allowlisted tuning rows with `key`, typed `value`, effective `source` and precedence `layer`, or `key`, `invalid: true` and optional source. No paths, raw invalid input, other projects or secrets. GET only; query strings return `400 OS_CONFIGURATION_QUERY`. |
| `desktop-summary` | Exact `project:read` | Current status, queued/active/approval counts and up to 20 recent allowed event rows from the live buffer and the bounded exact-project event-store tail. At most 64 KiB from each of the current and previous two UTC days is checked. Rows have type, time, source and a response-local ordinal. Actor only comes from a named approval requester. A recorded boolean approval outcome can add `decision: "approved"` or `"denied"`. Task text, arguments, event IDs and original events are not sent. |
| `agents` | Exact `project:read` | Agent names only. No profile, prompt, tools or write surface in this view. |
| `jobs` | Exact `project:read` | Up to 20 tracked Console jobs, newest admitted first, with ID/status and a truncation indicator. Does not show prompts, errors, raw run IDs or the separate preview Worker. |
| `memory-summary` | Console admin and exact registered project | Presence, latest update and category counts only from a bounded memory snapshot. No entries, metadata paths or notes. |

For the existing `desktop-summary` path, the single query `view=manifest-validation` selects a separate read-only view. It additionally requires the existing Console admin check and a configured private preview catalog. It returns `{schemaVersion: 1, project_id, kind: "manifest-validation", tasks, truncated}`. Read at most the existing 1 MiB/200-task snapshot; filter to the exact registered project’s manifest scope before selecting the latest 10 updated tasks. Each task has `task_id`, `package_id`, `status`, `updated_at`, `checkpoint_recorded`, `last_attempt_id` (`null` if nothing was recorded), and `review` (`null` or `{decision, at}` with `pending`, `approved`, `refused`, or `cancelled`). The time is the recorded requested or decided time. No manifest bodies, scopes outside that project, lease details, request identifiers, checkpoint digests, worker environment or paths. An unconfigured catalog returns `404 OS_PROJECT_VALIDATION_DISABLED`, extra or repeated parameters `400 OS_PROJECT_VALIDATION_QUERY`, and a failed store read `503 OS_PROJECT_VALIDATION_UNAVAILABLE`. The untagged exact-project activity response and the admin System-only validation list are unchanged. Neither view changes tasks or grants authority to the Worker.

### Opt-in single-host validation admission

| Method and path suffix | Required access | Result |
| --- | --- | --- |
| `POST manifest-validation` | Console admin and exact registered `project:write` | `202` only after one validation Task is durable. Returns `{schemaVersion: 1, project_id, task_id, correlation_id}`. |
| `GET manifest-validation/:taskId` | Console admin and exact registered `project:read` | Same identity fields plus `status`, `last_attempt_id` and `checkpoint_recorded`. Reads only an admission in the exact project. |

These paths are off by default. Opt-in is Linux-only, with `AGENT_OS_ENABLE_PROJECT_VALIDATION_SUBMIT=1` and an existing absolute private catalog directory owned by the running service account. They do not start a Worker or change the existing `/run` route. Use only an existing separately operated fixed manifest validator with the same local catalog directory. There is no client-selected storage, operation, retry policy, project alias, permission, Run, Session, or command.

POST takes `application/json` (at most 16 KiB) with exactly `{request_key, manifest}`. Use a fresh, non-secret key of 16 to 64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit. The manifest must name the exact project and describe a static text card or text widget with the local `portable` source marker, no dependencies or requested capabilities, and a matching fixed declarative entry. No submission installs, runs or registers a package. Avoid including private information in manifest text; it is retained privately with the task. If the acknowledgement is lost, retry with the same key and input: while the stored Task is retained, the response returns its original ID. A different manifest under the same project/key is `409 OS_PROJECT_VALIDATION_CONFLICT`. Do not retry with a fresh key when the outcome is uncertain.

Both routes reject queries. Wrong-scope or unsupported inputs return `400`; oversized declared bodies return `413`, and the streaming reader closes an over-limit connection. Non-JSON media returns `415`. Disabled, absent project/task and another project's task return `404`; corrupt or unavailable storage returns a redacted `503`. Responses are `no-store` and do not include manifest bodies, raw request keys, exact lease values, credentials or proof digests. Completion is schema and digest validation, not an approval or an external effect. Production Run linkage, deployment authorization, recovery on a target service manager and any other Worker effect remain separate.

Existing Files preview and Console editor use the original Console administrator check, `CONSOLE_FILE_MANAGER_ENABLED`, and project-bound routes. Both UIs request `GET /api/files/content` with `encoding=utf8-strict`, along with the existing project and path. An undecodable non-binary file returns `content: null` and `unsupported_encoding: true`; binary and oversized responses are unchanged. Requests without this option retain their legacy behavior. The Desktop opens the existing Console editor in View mode. An explicit save (including the Save keyboard shortcut) uses the existing optimistic write with the loaded modification timestamp and preserves a UTF-8 byte-order mark and uniform line endings. For an explicit Desktop download, the client uses the existing authenticated `GET /api/files/download` with the exact project and path. It accepts only an attachment response of at most 4 MiB, even when a listed file has grown. The final link points to local prepared bytes, not to a URL with a credential. The client aborts preparation and revokes that link when leaving the selection. Image preview reads the same authorized bytes with a smaller 1 MiB cap. Simple static WebP is checked for one RIFF chunk and bounded declared dimensions before native decode. No new endpoint or change to Console download rules. There is no generic app dispatch endpoint.

The **Code index** panel uses that same exact-project download route only for `tags.jsonl` or `reports/tags.jsonl`, at most 256 KiB. The browser projects saved symbol data locally. It does not call an indexing service or fetch reported locations. There is no new API, file grant or server-side Ctags dependency.

**Database tables** uses the existing authorized download route for `sqlite-tables.json` or `reports/sqlite-tables.json`, up to 128 KiB. It projects only saved SQLite main-schema table/view metadata in the browser. There is no API for SQL, database connections or row access.



The Console UI warns that deleting is permanent and names the project and exact relative path before sending `DELETE /api/files`. It sends optional `expected_type` and `expected_mtime_ms` together; a 409 means the listed item changed, and the UI does not retry deletion. This check only compares the addressed entry's type and millisecond modification time, not the contents of a directory tree or concurrent native filesystem writers. Older clients can omit both parameters and keep the existing behavior. The separate Linux Owner File Manager uses its own recoverable Trash, not the Console delete route.

Authorized requests that reach the Console Storage adapter to create, save, move, copy, extract, upload or delete record a best-effort audit outcome under the existing admin Logs `audit` source. The entry names the operation, project ID when available, and admin credential or password-session category. It records no file path, filename, bytes, request body or credential value. Successful filesystem calls are recorded after they return; this is not an atomic transaction or tamper-evident store. The existing log level, retention and file settings apply, and reads, pre-adapter refusals and canceled UI confirmations are not recorded here.

## Existing Terminal

The built-in Terminal window and Console modal use the existing admin-only `/api/terminal` routes, subject to `CONSOLE_TERMINAL_ENABLED`. `GET /api/terminal` lists current sessions and the installation-wide limit. Desktop displays only the selected registered project’s sessions. Only **New terminal** sends `POST /api/terminal` with `projectId`, `cols` and `rows`. Attach and reconnect use `GET /api/terminal/:id/stream` (snapshot, output and exit); input and resize use the existing `POST` actions. Leaving a window closes only its stream. An explicit **Stop** sends `DELETE /api/terminal/:id`. Authorized opens and explicit stops that reach the Terminal adapter emit best-effort redacted records to the existing admin-only Logs audit source. A stop request does not certify that the process exited. See [Terminal lifecycle audit](terminal-runtime.md#terminal-lifecycle-audit) for exact fields and outcomes. The Tests, Code index and Database tables panes can open a separate Console Project Terminal with exactly one named project. Its read-only `GET /api/terminal?projectId=<id>` preserves the existing admin and enablement gates, returns `project_id`, `mode`, `max_sessions`, `capacityReached` and only that project's sessions without working-directory paths, and rejects empty, duplicate or unknown project IDs. The deep link opens the scoped view without selecting or starting a shell. Only a subsequent explicit New terminal or existing-session selection can start or attach. No command, SQL, index or report path is passed. Ordinary Console Terminal behavior is unchanged. No new package permission or sandbox is created.

## Desktop legacy widget adapter

`GET /api/dashboard?view=desktop-widgets` keeps Home's `project:read` authorization and returns `{enabled, sections, unavailableCount}`. Definitions are in the same order as on Home, with titles, text, display mode, optional title links, field labels and formatting, and a boolean indicating a data source. The Desktop response omits source URLs, field paths and store/error paths. `GET /api/dashboard/widgets/:id/data?view=desktop-widgets` uses the original Dashboard value response, permissions, cache and source policy.

With `AGENT_OS_LEGACY_WIDGET_ADAPTER=0`, the tagged listing returns `enabled: false` and no sections, and tagged value requests return 404. Untagged Home routes and the WidgetStore are unchanged. The default is `1`. This switch does not migrate or remove any data.

## Offline operator registry query

`node bin/agent-os-catalog.js DIRECTORY registry [--q QUERY --scope KIND --scope-id ID --offset N --limit N]` reads the existing private catalog without mutating it. It returns `{schemaVersion, storage, total, packages, nextOffset}`. `storage` names the relative `catalog.json` file. `packages` contains ID, name, type, scope, active/previous version, installation status, `lifecycleEventId` (the active entry's latest lifecycle change, or null), and `{events, truncated}` for the latest 20 matching audit records. It does not return manifests, capability grants, service digests or absolute paths. Filter by a scope kind or its exact ID; a system scope cannot have an ID. The query matches ID or case-insensitive name before paging. Scope filters are query filters for an already trusted local operator, not authorization. There is no new HTTP route; the Desktop cards API keeps its existing restricted projection.


Use `remove MANIFEST.json --expect-lifecycle EVENT_ID` only from the trusted local operator CLI with the exact current manifest and `lifecycleEventId`. This is a compare-and-remove on the catalog row, not a package-code or app-data deletion. A matching removal retries without a second event; a changed or reinstalled row returns `OS_PACKAGE_CONFLICT`. The lifecycle event ID is not a permission or approval token and is not exported through the browser registry.

## QA-002: contract gate on the shipped API surface

The Agent OS plan now ships 14 HTTP method/path pairs. `test/web/routes.test.js` checks the exact route inventory, including the routes that predate Agent OS. `test/agent-os/http-contract.test.js` matches all 14 pairs and 15 response variants to the machine-readable registry and exercises each with nonempty where applicable, authenticated, signed-out and out-of-scope live fixtures. Contract fixtures exercise the actual HTTP server with isolated local data, not only UI visibility:

| Surface | Exact fixture under `test/agent-os/` |
| --- | --- |
| `GET cards`, `GET package-history` | `cards-api.test.js` |
| `GET system` | `system-api.test.js` |
| `GET core-resource-status` | `core-resources.test.js` |
| `GET validation-status` | `validation-api.test.js` |
| `GET notes`, `PUT notes` | `notes-api.test.js` |
| `GET owner-desktop`, `PUT owner-desktop` | `owner-desktop-api.test.js` |
| `GET desktop-summary` (including exact-project Worker view), `GET agents` | `project-summary-api.test.js` |
| `GET configuration-summary` (exact project, admin) | `project-configuration-api.test.js` |
| `GET jobs` (exact project) | `jobs-api.test.js` |
| `GET memory-summary` (exact project, admin) | `memory-api.test.js` |

Fixtures check the projected shapes, authentication and scoped authorization, and defined absence, validation or unavailable responses. Notes and owner layout writes use compare-and-save rather than an idempotency key: a replay of the original successful request with its old revision returns 409 without rewriting bytes; a resubmission of the same state at the current revision returns the existing result without advancing it. A lost response can be reconciled with a fresh GET before resubmitting. Appearance commits also compare revisions but record each accepted action; preview tickets only affect short-lived preview state.

`ci/visual/agent-os-spot.js` also exercises the tagged changes on earlier widget and file endpoints. Untagged Home values and legacy file decoding stay compatible. The inventory and fixtures should be extended for later APIs, including an explicit version or migration path for any incompatible change. They do not certify future production Runtime, Storage Broker or Workspace mutation endpoints.
