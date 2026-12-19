"use strict";

// Data-only, JSON Schema draft-07. This registry describes the shipped
// preview; it is not a router, authorizer or grant. See docs/agent-os/api.md.
const { domainSchemas, id, opaqueId, object, oneOf, version, timestamp, ownerDesktopBuiltIns } = require("./DomainSchemas");
const { packageHistoryNames } = require("./EventCatalog");
const ThemeHttp = require("./theme/HttpContract");
const bool = { type: "boolean" };
const integer = (minimum, maximum) => ({ type: "integer", minimum, ...(maximum === undefined ? {} : { maximum }) });
const text = (maxLength, minLength = 0) => ({ type: "string", minLength, ...(maxLength === undefined ? {} : { maxLength }) });
const pattern = value => ({ type: "string", pattern: value });
const array = (items, maxItems) => ({ type: "array", items, ...(maxItems === undefined ? {} : { maxItems }) });
const nullable = item => ({ anyOf: [item, { type: "null" }] });
const v1 = { const: 1 };
const project = { schemaVersion: v1, project_id: opaqueId };
const versioned = fields => object({ schemaVersion: v1, ...fields });
const projectView = fields => object({ ...project, ...fields });
const taskId = pattern("^[a-f0-9-]{36}$");
const attemptId = pattern("^attempt-[a-f0-9-]{36,64}$");
const workerName = pattern("^[a-z][a-z0-9-]{0,63}$");
const workerStates = ["queued", "running", "blocked", "paused", "completed", "failed", "cancelled"];
const validationKind = { const: "manifest-validation" };
const values = keys => Object.fromEntries(keys.map(key => [key, integer(0)]));
const globalSource = oneOf("default", "environment", "override");
const source = oneOf(...globalSource.enum, "project", "session");
const configurationKey = oneOf("AGENT_TEMPERATURE", "AGENT_VERBOSE", "KEEP_RECENT_EXCHANGES", "MAX_ITERATIONS", "MAX_PARALLEL_TOOLS");
const spaceId = pattern("^space-[1-9][0-9]{0,3}$");
const desktopTarget = { anyOf: [
    oneOf(...ownerDesktopBuiltIns.map(name => `built-in:${name}`)),
    pattern("^(?:project:|resource:project-activity:)[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"),
    { ...pattern("^card:[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$"), maxLength: 105 }
] };
const layout = object({
    spaces: { ...array(spaceId, 6), minItems: 1, uniqueItems: true, contains: { const: "space-1" } }, selected: spaceId,
    windows: array(object({ id: desktopTarget, space: spaceId,
        bounds: object({ x: integer(0, 10000), y: integer(0, 10000), w: integer(1, 10000), h: integer(1, 10000) }),
        maximized: bool, minimized: bool }), 24),
    pins: { ...array(desktopTarget, 32), uniqueItems: true }
});
const noteFields = { revision: integer(0, Number.MAX_SAFE_INTEGER - 1), text: text(16 * 1024) };
const layoutFields = { revision: integer(0, Number.MAX_SAFE_INTEGER - 2), layout, restoreOnSignIn: bool };
const card = {
    anyOf: [false, true].flatMap(widget => [false, true].map(installed => object({
        id, name: text(120, 1), version, body: installed ? text(widget ? 2000 : 1200, 1) : { type: "null" },
        status: installed ? { const: "installed" } : widget ? { const: "disabled" } : oneOf("disabled", "service-unavailable", "access-required"),
        ...(widget ? { kind: { const: "widget" }, section: text(40, 1) } : {})
    })))
};
const ownerFields = { ...layoutFields, layout: nullable(layout), updatedAt: nullable(timestamp) };
const notesResult = versioned({ ...noteFields, updatedAt: nullable(timestamp) });
const eventType = oneOf("approval:request", "approval:resolved", "run:queued", "run:start", "run:end", "run:error", "plan:step_synced", "delegation:start", "delegation:end", "queue:changed", "context:memory");
const eventFields = { project_id: opaqueId, ordinal: integer(0, 19), type: eventType, at: timestamp,
    actor: nullable(text(80, 1)), source: { const: "console-project" }, decision: oneOf("approved", "denied") };
const workerAttempt = nullable(object({ id: attemptId, worker: workerName,
    outcome: oneOf("running", "completed", "recovered", "interrupted", "worker-failed", "paused", "cancelled"),
    hasCheckpoint: bool, metrics: nullable(object({ validationMicros: timestamp, cpuMicros: timestamp, rssBytes: integer(1) })) }));
const daemonObservation = { oneOf: [
    object({ state: oneOf("recent", "stale"), lastCheckedAt: timestamp }),
    object({ state: oneOf("recent", "stale"), lastCheckedAt: timestamp, slots: { oneOf:
        [1, 2, 3, 4].flatMap(configured => Array.from({ length: configured + 1 }, (_, peakObserved) => object({
            configured: { const: configured }, inUse: integer(0, peakObserved), peakObserved: { const: peakObserved }
        }))) } }),
    object({ state: oneOf("not-reported", "unavailable"), lastCheckedAt: { type: "null" } })
] };
const safeError = (codes) => versioned({ code: oneOf(...codes), error: text(undefined, 1) });
const consoleError = { type: "object", properties: { error: text(undefined, 1), schemaVersion: false }, required: ["error"] };
const defaults = { 401: consoleError, 429: consoleError };
const middlewareErrors = { ...defaults, 403: consoleError };
const scoped = { 403: consoleError, 404: consoleError };
const versionedErrors = definitions => Object.fromEntries(Object.entries(definitions).map(([status, code]) => [status, safeError(code.split(" "))]));
const operatorPath = suffix => `/api/agent-os/v1/${suffix}`;
const projectPath = suffix => `/api/projects/:projectId/${suffix}`;
const compareAndSave = { mediaType: "application/json", mode: "compare-and-save", replay: "stale-revision-409", unchanged: "no-revision-increment" };
const contract = (method, path, auth, success, errors = {}, request = null) => ({ method, path, auth, successStatus: 200, success, errors: { ...defaults, ...errors }, request });
const read = (path, auth, success, errors, query) => contract("GET", path, auth, success, errors, query ? { query } : null);
const admin = "console-admin";
const exact = "exact-project-read";
const exactAdmin = "console-admin-and-exact-project-read";
const owner = "owner-password-session";
const catalog = { 403: "OS_CATALOG_FORBIDDEN", 404: "OS_CATALOG_DISABLED", 503: "OS_CATALOG_UNAVAILABLE" };
const notesErrors = { 403: "OS_NOTES_FORBIDDEN", 404: "OS_CATALOG_DISABLED OS_NOTES_DISABLED", 503: "OS_NOTES_UNAVAILABLE" };
const ownerErrors = { 400: "OS_OWNER_DESKTOP_INVALID", 403: "OS_OWNER_DESKTOP_FORBIDDEN", 404: "OS_OWNER_DESKTOP_DISABLED", 503: "OS_OWNER_DESKTOP_UNAVAILABLE" };
const admissionFields = { task_id: taskId, correlation_id: pattern("^pval1\\.[0-9a-f]{64}$") };
const admissionErrors = { ...scoped, ...versionedErrors({ 400: "OS_PROJECT_VALIDATION_INPUT", 503: "OS_PROJECT_VALIDATION_UNAVAILABLE" }),
    404: { anyOf: [consoleError, safeError(["OS_PROJECT_VALIDATION_ADMISSION_DISABLED", "OS_PROJECT_VALIDATION_NOT_FOUND"])] } };

const routes = {
    ...ThemeHttp.routes({ contract, read, versioned, versionedErrors, compareAndSave }),
    cards: read(operatorPath("cards"), admin, versioned({ cards: array(card, 50), nextOffset: nullable(integer(0)), notesEnabled: bool }),
        versionedErrors({ ...catalog, 400: "OS_INVALID_PAGE OS_INVALID_SEARCH" }),
        object({ offset: { ...integer(0, 999999), default: 0 }, limit: { ...integer(1, 50), default: 20 }, q: { ...text(100), ...pattern("^[^\\x00-\\x1f\\x7f]*$") } }, [])),
    history: read(operatorPath("package-history"), admin, versioned({ events: array(object({ id: opaqueId,
        name: oneOf(...packageHistoryNames),
        at: timestamp, actor: opaqueId, source: { const: "catalog" }, packageId: id, version, findInLauncher: bool }), 20), truncated: bool }), versionedErrors(catalog)),
    system: read(operatorPath("system"), admin, versioned({ settings: array(object({ key: oneOf("MAX_ITERATIONS", "MAX_RUN_MS", "RUN_HISTORY_LIMIT"),
        value: { type: "number" }, source: globalSource }), 3), core: object(values(["rssBytes", "heapUsedBytes", "uptimeSeconds"])) }), versionedErrors({ 403: "OS_SYSTEM_FORBIDDEN" })),
    coreResources: read(operatorPath("core-resource-status"), admin, versioned({ measuredProcess: { const: "core-web" },
        sampledAt: timestamp, rssBytes: integer(1), uptimeSeconds: integer(0),
        heap: object({ usedBytes: integer(0), limitBytes: integer(1), percentOfLimit: integer(0, 100), level: oneOf("below-watch", "watch", "high") }),
        cpu: object(values(["userMicros", "systemMicros"])) }),
        versionedErrors({ 400: "OS_CORE_RESOURCES_QUERY", 403: "OS_SYSTEM_FORBIDDEN", 503: "OS_CORE_RESOURCES_UNAVAILABLE" }), object({})),
    validation: read(operatorPath("validation-status"), admin, versioned({ kind: validationKind, counts: object(values(workerStates)),
        tasks: array(object({ id: taskId, packageId: id, status: oneOf(...workerStates), updatedAt: timestamp, readyAt: nullable(timestamp),
            leaseUntil: nullable(timestamp), reviewRequired: bool, attempts: integer(0, 4), lastAttempt: workerAttempt }), 10), truncated: bool, daemonObservation }),
        versionedErrors({ 403: "OS_VALIDATION_FORBIDDEN", 404: "OS_CATALOG_DISABLED", 503: "OS_VALIDATION_UNAVAILABLE" })),
    notes: read(operatorPath("notes"), admin, notesResult, versionedErrors(notesErrors)),
    saveNotes: contract("PUT", operatorPath("notes"), admin, notesResult, versionedErrors({ ...notesErrors, 400: "OS_NOTES_INVALID",
        409: "OS_NOTES_CONFLICT OS_NOTES_BUSY", 413: "OS_NOTES_TOO_LARGE", 415: "OS_NOTES_UNSUPPORTED_MEDIA" }),
    { body: object(noteFields), ...compareAndSave, maxJsonBytes: 100 * 1024, maxTextUtf8Bytes: 16 * 1024 }),
    owner: read(operatorPath("owner-desktop"), owner, versioned({ ...ownerFields, targets: object({ projects: array(object({ id: opaqueId, name: text() }), 56),
        cards: array(card, 56) }) }), versionedErrors(ownerErrors), object({})),
    saveOwner: contract("PUT", operatorPath("owner-desktop"), owner, versioned({ ...ownerFields, layout }), versionedErrors({ ...ownerErrors,
        409: "OS_OWNER_DESKTOP_CONFLICT OS_OWNER_DESKTOP_BUSY", 413: "OS_OWNER_DESKTOP_TOO_LARGE", 415: "OS_OWNER_DESKTOP_UNSUPPORTED_MEDIA" }),
    { body: object(layoutFields), query: object({}), ...compareAndSave, maxJsonBytes: 16 * 1024 }),
    desktop: read(projectPath("desktop-summary"), exact, projectView({ status: oneOf("idle", "running", "complete", "completed", "done", "error", "failed", "paused", "planned", "cancelled", "unknown"),
        ...values(["queue_length", "active_count", "approval_count"]), events: array(object(eventFields, Object.keys(eventFields).filter(k => k !== "decision")), 20) }), scoped),
    projectWorker: read(projectPath("desktop-summary"), exactAdmin, projectView({ kind: validationKind, tasks: array(object({ task_id: taskId, package_id: id,
        status: oneOf(...workerStates), updated_at: timestamp, checkpoint_recorded: bool, last_attempt_id: nullable(attemptId), review: nullable(object({ decision: oneOf("pending", "approved", "refused", "cancelled"), at: timestamp })) }), 10),
    truncated: bool }), { ...scoped, ...versionedErrors({ 400: "OS_PROJECT_VALIDATION_QUERY", 503: "OS_PROJECT_VALIDATION_UNAVAILABLE" }),
        404: { anyOf: [consoleError, safeError(["OS_PROJECT_VALIDATION_DISABLED"])] } }, object({ view: validationKind })),
    submitProjectValidation: { ...contract("POST", projectPath("manifest-validation"), "console-admin-and-exact-project-write", projectView(admissionFields),
        { ...admissionErrors, ...versionedErrors({ 409: "OS_PROJECT_VALIDATION_CONFLICT", 413: "OS_PROJECT_VALIDATION_INPUT", 415: "OS_PROJECT_VALIDATION_INPUT" }) },
        { body: object({ request_key: pattern("^[a-zA-Z0-9][a-zA-Z0-9_-]{15,63}(?![\\s\\S])"), manifest: domainSchemas.manifest }),
            query: object({}), maxJsonBytes: 16 * 1024, mode: "durable-project-validation", replay: "same-input-same-task" }), successStatus: 202 },
    projectValidationTask: read(projectPath("manifest-validation/:taskId"), exactAdmin,
        projectView({ ...admissionFields, status: oneOf(...workerStates), last_attempt_id: nullable(attemptId), checkpoint_recorded: bool }), admissionErrors, object({})),
    agents: read(projectPath("agents"), exact, projectView({ agents: array(object({ name: text() })) }), scoped),
    jobs: read(projectPath("jobs"), exact, projectView({ jobs: array(object({ job_id: taskId, project_id: opaqueId,
        status: oneOf("queued", "running", "done", "failed", "cancelled", "planned") }), 20), truncated: bool }), scoped),
    memory: read(projectPath("memory-summary"), exactAdmin, projectView({ present: bool, updatedAt: nullable(text(40)),
        counts: object(values(["goals", "decisions", "files", "requirements", "constraints", "facts", "open_tasks", "done"])) }),
    { ...scoped, ...versionedErrors({ 503: "OS_MEMORY_UNAVAILABLE" }) }),
    configuration: read(projectPath("configuration-summary"), exactAdmin, projectView({ settings: array({ anyOf: [
        object({ key: configurationKey, value: { anyOf: [{ type: "number" }, bool] }, source, layer: oneOf("system", "global", "project", "session") }),
        object({ key: configurationKey, invalid: { const: true }, source }, ["key", "invalid"])
    ] }, 5) }), { ...scoped, ...versionedErrors({ 400: "OS_CONFIGURATION_QUERY", 503: "OS_CONFIGURATION_UNAVAILABLE" }) }, object({}))
};

module.exports = { schemaVersion: 1, schemaDialect: "https://json-schema.org/draft-07/schema#", middlewareErrors, routes };
