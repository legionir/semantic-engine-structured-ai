"use strict";

/*
|--------------------------------------------------------------------------
| Plan Progress Sync (RT-18, R18)
|--------------------------------------------------------------------------
|
| A plan that stays on "1 of 7 done" while the workspace fills with the
| steps' files lies to the user. After a successful write tool in the main
| agent, the written paths are matched against the open plan steps.
|
| Matching is deliberately conservative:
|   - a step only matches through the file names it names itself (title or
|     evidence); a name matches a written path by its basename, or by its
|     path suffix when the step names a path;
|   - a path two or more open steps name moves nothing;
|   - a step moves to done only when every file it names has been written
|     in this run; until then a pending step only moves to in_progress, so
|     writing index.js never closes "write index.js, app.js and routes.js".
|
| The write-tool list (fs_write, fs_edit, apply_patch) is shared with the
| orchestrator's direct-write runtime_notice (RunState), which is the one
| warning for that case; this module only syncs progress.
|
| The plan file is re-read only when it changed on disk (mtime, size,
| inode), and saved only when a step's status really changes.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const PlanRepository = require("../tools/planning/PlanRepository");
const PlanModel = require("../tools/planning/PlanModel");
const WriteTools = require("./WriteTools");

/* file names shorter than this are too generic to match a step on;
   RT-13: unmatched written files before Main is reminded to update the
   plan, and how many reminders one run gets */
const LIMITS = Object.freeze({
    minPathChars: 4,
    staleAfterFiles: 2,
    staleNotices: 2
});

const MIN_PATH_CHARS = LIMITS.minPathChars;

/* a file name or relative path with an extension, as a step names it */
const FILE_TOKEN = /[A-Za-z0-9_@~][\w@~.\-/]*\.[A-Za-z0-9]{1,10}\b/g;


const writtenPaths = WriteTools.writtenPaths;


const normalise = value =>
    String(value).trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();


/* the files a step names: its title and evidence, deduplicated */
function namedFiles(step) {

    const text = `${step.title || ""} ${step.evidence || ""}`;
    const found = new Set();

    for (const match of text.matchAll(FILE_TOKEN)) {

        const token = normalise(match[0]).replace(/[.]+$/, "");

        if (path.posix.basename(token).length >= MIN_PATH_CHARS) {
            found.add(token);
        }
    }

    return [...found];
}


/* a step's named file matches a written path by basename, or by suffix for a path */
function fileMatches(named, written) {

    const target = normalise(written);

    if (named.includes("/")) {
        return target === named || target.endsWith(`/${named}`);
    }

    return path.posix.basename(target) === named;
}


function matchesStep(written, step) {

    return namedFiles(step).some(named => fileMatches(named, written));
}


/*
| The one open step every written path points at, or null when the
| evidence is ambiguous (no plan, nothing open, zero or several candidates).
*/
function matchedStep(plan, paths) {

    if (!plan || !Array.isArray(plan.phases) || plan.phases.length === 0) {
        return null;
    }

    const open = PlanModel.allSteps(plan).filter(
        step => step.status === "pending" || step.status === "in_progress"
    );

    if (open.length === 0 || paths.length === 0) {
        return null;
    }

    const candidates = open.filter(
        step => paths.every(written => matchesStep(written, step))
    );

    if (candidates.length !== 1) {
        return null;
    }

    return candidates[0];
}


/*
| The status a matched step moves to: done once every file it names has
| been written in this run, in_progress otherwise.
*/
function nextStatus(step, writtenSoFar) {

    const named = namedFiles(step);
    const written = [...writtenSoFar];

    const complete =
        named.length > 0 &&
        named.every(file => written.some(candidate => fileMatches(file, candidate)));

    return complete ? "done" : "in_progress";
}


/* plan reads keyed on the file's identity, so an unchanged plan is not re-parsed */
const planCache = { file: null, key: null, plan: null };

function fileKey(file) {

    try {
        const stat = fs.statSync(file);
        return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch (error) {
        if (error.code === "ENOENT") return "missing";
        throw error;
    }
}


function loadPlanCached() {

    const file = PlanRepository.planPath();
    const key = fileKey(file);

    if (planCache.file !== file || planCache.key !== key || !planCache.plan) {
        planCache.file = file;
        planCache.key = key;
        planCache.plan = PlanRepository.loadPlan();
    }

    /* callers mutate the plan they get */
    return structuredClone(planCache.plan);
}


function forgetCachedPlan() {

    planCache.file = null;
    planCache.key = null;
    planCache.plan = null;
}


/*
| Called from the main agent's tool-result path. Moves the matched step and
| returns what happened, or null when nothing matched. `writtenSoFar` holds
| every path written in this run, this batch included.
*/
function syncAfterTools({ toolCalls, results, events, logLine, writtenSoFar }) {

    const paths = writtenPaths(toolCalls, results);

    if (paths.length === 0) {
        return null;
    }

    const runWrites = writtenSoFar instanceof Set ? writtenSoFar : new Set(paths);

    for (const written of paths) runWrites.add(written);

    let plan;

    try {
        plan = loadPlanCached();
    } catch (error) {
        logLine?.(null, `Plan progress sync skipped: ${error.message}`);
        return null;
    }

    const step = matchedStep(plan, paths);

    if (!step) {
        return null;
    }

    /* the step object inside the plan itself: allSteps hands out copies,
       so a status set on one of those was never saved */
    const target = plan.phases
        .flatMap(phase => Array.isArray(phase.steps) ? phase.steps : [])
        .find(item => item && item.id === step.id);

    if (!target || (target.status !== "pending" && target.status !== "in_progress")) {
        return null;
    }

    const status = nextStatus(target, runWrites);

    if (status === target.status) {
        return null;
    }

    target.status = status;
    target.updated_at = new Date().toISOString();

    if (status === "done") {
        target.evidence = `Auto-synced from tool output: ${paths.join(", ")}`;
    }

    PlanRepository.savePlan(plan);
    forgetCachedPlan();

    events.emit("plan:step_synced", {
        step: target.id,
        title: target.title || null,
        status,
        files: paths
    });

    logLine?.(
        null,
        `Plan step ${target.id} marked ${status} from tool output (${paths.join(", ")}).`
    );

    return { step: target.id, status, files: paths };
}


function syncDelegationResults(delegations, results, events, logLine) {

    if (!Array.isArray(delegations) || !Array.isArray(results)) {
        return [];
    }

    let plan;

    try {
        plan = loadPlanCached();
    } catch (error) {
        logLine?.(null, `Delegation plan sync skipped: ${error.message}`);
        return [];
    }

    const resultById = new Map(results.map(result => [result.id, result]));
    const targets = new Map(
        plan.phases.flatMap(phase => Array.isArray(phase.steps) ? phase.steps : [])
            .map(step => [step.id, step])
    );
    const updates = [];

    for (const delegation of delegations) {

        const stepId = delegation?.plan_step_id;
        const result = resultById.get(delegation?.id);
        const target = targets.get(stepId);

        if (
            typeof stepId !== "string" ||
            !result ||
            !target ||
            (target.status !== "pending" && target.status !== "in_progress")
        ) {
            continue;
        }

        const status = result.success === true ? "done" : "blocked";

        if (target.status === status) {
            continue;
        }

        const evidence = result.success === true
            ? `Delegation ${delegation.id} completed successfully.`
            : `Delegation ${delegation.id} blocked (${result.error?.code || "DELEGATION_FAILED"}).`;

        target.status = status;
        target.updated_at = new Date().toISOString();
        target.evidence = [target.evidence, evidence].filter(Boolean).join("\n");

        updates.push({
            step: target.id,
            title: target.title || null,
            status,
            delegation_id: delegation.id
        });
    }

    if (updates.length === 0) {
        return [];
    }

    try {
        PlanRepository.savePlan(plan);
        forgetCachedPlan();
    } catch (error) {
        logLine?.(null, `Delegation plan sync failed: ${error.message}`);
        return [];
    }

    for (const update of updates) {
        events?.emit("plan:step_synced", {
            ...update,
            source: "delegation"
        });
        logLine?.(
            null,
            `Plan step ${update.step} marked ${update.status} from delegation ${update.delegation_id}.`
        );
    }

    return updates;
}


/*
| RT-13: written paths that no open step names at all (not ambiguous:
| none). After LIMITS.staleAfterFiles of them the plan is falling behind
| the work, so Main gets a plan_update reminder and the console a
| plan:stale badge. A run gets LIMITS.staleNotices reminders at most.
*/
function staleNotice({ h, paths, progress }) {

    if (!progress || paths.length === 0 || (progress.planStaleNotices || 0) >= LIMITS.staleNotices) {
        return null;
    }

    const plan = loadPlanCached();

    if (!plan || !Array.isArray(plan.phases)) return null;

    const open = PlanModel.allSteps(plan).filter(step => step.status === "pending" || step.status === "in_progress");

    if (open.length === 0) return null;

    if (!(progress.unmatchedWrites instanceof Set)) progress.unmatchedWrites = new Set();

    for (const written of paths) {
        if (!open.some(step => matchesStep(written, step))) progress.unmatchedWrites.add(written);
    }

    if (progress.unmatchedWrites.size < LIMITS.staleAfterFiles) return null;

    const files = [...progress.unmatchedWrites].slice(0, 8);
    const steps = open.slice(0, 8).map(step => ({ id: step.id, title: step.title || "", status: step.status }));

    progress.unmatchedWrites = new Set();
    progress.planStaleNotices = (progress.planStaleNotices || 0) + 1;

    h.events.emit("plan:stale", { files, open_steps: open.length });

    return {
        role: "user", runtime: true,
        content: JSON.stringify({
            type: "runtime_notice",
            notice: "plan_stale",
            files,
            open_steps: steps,
            instruction:
                `These written files match no open plan step: ${files.join(", ")}. ` +
                "Call plan_update to record the step this work belongs to (in_progress, or done with evidence), " +
                "or add a step for it, so the plan shows the progress that was really made."
        })
    };
}


/*
| One call from the main agent's tool-result path. Errors are swallowed
| here, the way the tools path treats every best-effort side quest. The
| direct-write warning is RunState's runtime_notice, not a second event.
| Returns the RT-13 plan_update reminder to append, or null.
*/
function observeToolResults({ h, scope, toolCalls, results, progress }) {

    try {

        if (progress && !(progress.writtenFiles instanceof Set)) {
            progress.writtenFiles = new Set();
        }

        const synced = syncAfterTools({
            toolCalls,
            results,
            events: h.events,
            logLine: h.logLine,
            writtenSoFar: progress ? progress.writtenFiles : undefined
        });

        return synced ? null : staleNotice({ h, paths: writtenPaths(toolCalls, results), progress });

    } catch (syncError) {

        h.logLine(scope, `Plan progress sync failed: ${syncError.message}`);
        return null;
    }
}


module.exports = {
    WRITE_TOOLS: WriteTools.WRITE_TOOLS,
    matchedStep,
    namedFiles,
    nextStatus,
    observeToolResults,
    syncDelegationResults,
    writtenPaths
};
