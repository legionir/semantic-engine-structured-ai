"use strict";

/*
|--------------------------------------------------------------------------
| Run scope (plan D7)
|--------------------------------------------------------------------------
|
| Which run and project the current async call chain belongs to, for the
| modules that keep per-run state (journal, telemetry, workspace profile,
| MCP interactions). Both come from AsyncLocalStorage frames the runtime
| already enters (RunManager.execute, ProjectOverride), so two projects
| running at once never read each other's values. Outside a run both are
| null and callers fall back to their process-wide default.
|--------------------------------------------------------------------------
*/

const { AsyncLocalStorage } = require("async_hooks");

const overrides = new AsyncLocalStorage();


function currentRun() {

    try {
        const { runManager } = require("./RunManager");
        return runManager && typeof runManager.current === "function" ? runManager.current() : null;
    } catch {
        return null; /* the runtime is not loaded (a bare script) */
    }
}


function currentRunId() {

    const run = currentRun();
    return (run && (run.runId || run.id)) || null;
}


/* the delegation override first, then the run's own project */
function currentProjectId() {

    try {
        const project = require("./ProjectOverride").effectiveProject();
        return (project && project.projectId) || null;
    } catch {
        return null;
    }
}


/* Values set for one call chain only (e.g. MCP interactivity per run) */
function runWith(values, fn) {

    return overrides.run({ ...(overrides.getStore() || {}), ...values }, fn);
}


function scoped(key, fallback) {

    const store = overrides.getStore();
    return store && Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback;
}


module.exports = {
    currentRun,
    currentRunId,
    currentProjectId,
    runWith,
    scoped
};
