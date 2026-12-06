"use strict";

/*
|--------------------------------------------------------------------------
| Plan progress for the conversation list (the home page's Continue card)
|--------------------------------------------------------------------------
|
| "step 5 of 8" from the project's plan, read the same way the console's
| snapshot reads it (runtime-context's currentPlanView through the
| project's own context). A project with no plan reports null.
|
| Review #16: the list is polled, and it used to read and parse every
| conversation's plan file on every poll. The result is now cached per
| project and re-read only when the plan file changed on disk (mtime,
| size, inode); a missing plan is cached the same way. A failure is logged
| at debug level instead of vanishing.
|--------------------------------------------------------------------------
*/

const fs = require("fs");

const PlanRepository = require("../../../agent/tools/planning/PlanRepository");
const { logs } = require("../../../agent/runtime/LogStore");

const cache = new Map();


/* the plan file's identity, "missing" when there is none */
function fileKey(file) {

    try {
        const stat = fs.statSync(file);
        return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return "missing";
        throw error;
    }
}


function summaryOf(view) {

    if (!view || view.exists === false || !(view.steps > 0)) return null;

    return {
        done: view.done,
        total: view.steps,
        in_progress: view.in_progress,
        complete: view.complete === true
    };
}


function planProgress(runtime, projectId) {

    const cacheKey = projectId || "";

    try {

        const inProject = fn => projectId
            ? runtime.runWithProject(runtime.resolveRunProjectContext({ projectId }), fn)
            : fn();

        return inProject(() => {

            const file = PlanRepository.planPath();
            const key = `${file}|${fileKey(file)}`;
            const cached = cache.get(cacheKey);

            if (cached && cached.key === key) {
                return cached.value;
            }

            const value = key.endsWith("|missing") ? null : summaryOf(runtime.currentPlanView());

            cache.set(cacheKey, { key, value });

            return value;
        });

    } catch (error) {

        cache.delete(cacheKey);

        logs.debug("console", `plan progress for the conversation list skipped: ${error && error.message}`, {
            project_id: projectId || null
        });

        return null;
    }
}


function clearPlanProgressCache() {

    cache.clear();
}


module.exports = { planProgress, clearPlanProgressCache };
