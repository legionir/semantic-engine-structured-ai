"use strict";

const { createHash } = require("node:crypto");
const { ContractError, validate } = require("./Contracts");
const { enqueue, readForDisplay } = require("./TaskStore");
const { validTime } = require("./TaskHistory");
const { runManager } = require("../runtime/RunManager");
const { currentSessionRef } = require("./TaskSessionRef");

const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{15,63}(?![\s\S])/;
const admissionPattern = /^pval1\.[0-9a-f]{64}$/;
const taskPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const MAX_LINKED_DELAY_MS = 24 * 60 * 60 * 1000;

// JSON property order is not a new request when the validated values match.
function ordered(value) {
    if (Array.isArray(value)) return value.map(ordered);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
    }
    return value;
}

function admitted(root, projectId, body, runId, schedule, sessionRef) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 2 ||
        !Object.hasOwn(body, "request_key") || !Object.hasOwn(body, "manifest") ||
        typeof body.request_key !== "string" || !keyPattern.test(body.request_key)) {
        throw new ContractError("OS_PROJECT_VALIDATION_INPUT", "Send one manifest and a 16 to 64 character request key.");
    }
    const manifest = validate("manifest", body.manifest);
    if (manifest.scope.kind !== "project" || manifest.scope.id !== projectId) {
        throw new ContractError("OS_PROJECT_VALIDATION_SCOPE", "The manifest must name this exact project.");
    }
    const card = manifest.type === "application" && manifest.view?.kind === "text-card";
    const widget = manifest.type === "widget" && manifest.view?.kind === "text-widget" && manifest.view.sourceId === "portable";
    if (!(card || widget) || manifest.runtime.entry !== manifest.view.kind || manifest.capabilities.length || manifest.dependencies.length) {
        throw new ContractError("OS_PROJECT_VALIDATION_UNSUPPORTED", "Only source-free static text cards and portable text widgets can be submitted.");
    }
    const boundary = runId ? [projectId, runId, body.request_key] : [projectId, body.request_key];
    const correlationId = (runId ? "pvalrun1." : "pval1.") + createHash("sha256").update(JSON.stringify(boundary)).digest("hex");
    // A request becomes acknowledged only after TaskStore durably publishes it.
    const taskId = enqueue(root, ordered(manifest), { requestId: correlationId, runId, ...schedule, sessionRef });
    return { schemaVersion: 1, project_id: projectId, task_id: taskId, correlation_id: correlationId, ...(runId ? { run_id: runId } : {}) };
}

function admit(root, projectId, body) {
    return admitted(root, projectId, body);
}

// Trusted Core adapter only. No Console route, tool or package calls this.
// It never accepts or resolves a Run ID supplied by a request or by a Worker.
function activeExactRun(projectId) {
    const run = runManager.current();
    if (!runManager.issuedContext(run) || runManager.get(run.runId) !== run || run.status !== "running" || run.cancellation.isCancelled || run.planMode || run.project?.synthetic === true ||
        typeof projectId !== "string" || !projectId || run.projectId !== projectId || (run.projectAccess && run.projectAccess.projectId !== projectId)) {
        throw new ContractError("OS_PROJECT_VALIDATION_RUN_SCOPE", "A current active Run for this exact project is required.");
    }
    return run;
}

function checkedSchedule(schedule) {
    if (schedule === undefined) return undefined;
    const at = Date.now();
    const readyAt = schedule && typeof schedule === "object" && !Array.isArray(schedule) && Object.keys(schedule).length === 1 &&
        Object.hasOwn(schedule, "readyAt") ? schedule.readyAt : null;
    if (!validTime(readyAt) || readyAt > at + MAX_LINKED_DELAY_MS) {
        throw new ContractError("OS_PROJECT_VALIDATION_DUE_TIME", "Use an exact local due time no more than 24 hours ahead.");
    }
    // Keep the original absolute due time for idempotent retries, including
    // after the due time has passed. The caller cannot set the admission clock.
    return { at, readyAt };
}

function admitFromCurrentRun(root, projectId, body, schedule) {
    const run = activeExactRun(projectId);
    return admitted(root, projectId, body, run.runId, checkedSchedule(schedule));
}

// Unmounted trusted Core variant. Session lookup is explicit, exact and is
// never attempted by the existing HTTP admission or plain Run adapter.
function admitFromCurrentSession(root, projectId, body, sessionId, schedule) {
    const run = activeExactRun(projectId);
    const due = checkedSchedule(schedule);
    const ref = currentSessionRef(run, sessionId);
    return admitted(root, projectId, body, run.runId, due, ref);
}

// Unmounted local-operator review candidate. No existing route, ordinary
// linked admission or ApprovalManager mode opts into a held request.
function admitHeldFromCurrentSession(root, projectId, body, sessionId, schedule) {
    const run = activeExactRun(projectId);
    const due = checkedSchedule(schedule);
    const ref = currentSessionRef(run, sessionId);
    return admitted(root, projectId, body, run.runId, { ...due, holdForReview: true }, ref);
}

async function status(root, projectId, taskId) {
    if (typeof taskId !== "string" || !taskPattern.test(taskId)) return null;
    const { tasks } = await readForDisplay(root);
    const row = tasks.find(item => item.id === taskId && admissionPattern.test(item.requestId ?? "") &&
        item.manifest.scope.kind === "project" && item.manifest.scope.id === projectId);
    if (!row) return null;
    const attempt = row.attempts.at(-1);
    return { schemaVersion: 1, project_id: projectId, task_id: row.id, correlation_id: row.requestId,
        status: row.status, last_attempt_id: attempt?.id ?? null, checkpoint_recorded: Boolean(attempt?.checkpoint) };
}

module.exports = { admit, admitFromCurrentRun, admitFromCurrentSession, admitHeldFromCurrentSession, status };
