"use strict";

/*
|--------------------------------------------------------------------------
| Plan Progress Sync (RT-18, R18)
|--------------------------------------------------------------------------
|
| A plan that stays on "1 of 7 done" while the workspace fills with the
| steps' files lies to the user. After a successful write tool in the main
| agent, the written paths are matched against the open plan steps: when
| exactly one open step matches, it is marked done with the files as
| evidence, so the plan trails reality by at most one step.
|
| Matching is deliberately conservative: a step only moves when the written
| path appears in the step's own title or evidence (file names, relative
| paths), and never when two or more open steps match the same path.
|--------------------------------------------------------------------------
*/

const path = require("path");

const PlanRepository = require("../tools/planning/PlanRepository");
const PlanModel = require("../tools/planning/PlanModel");

const WRITE_TOOLS = new Set(["fs_write", "fs_append", "apply_patch"]);

/* paths shorter than this are too generic to match a step on */
const LIMITS = Object.freeze({
    minPathChars: 4
});

const MIN_PATH_CHARS = LIMITS.minPathChars;


function writtenPaths(toolCalls, results) {

    const paths = [];

    for (let index = 0; index < toolCalls.length; index++) {

        const call = toolCalls[index];
        const result = results[index];

        if (!call || !WRITE_TOOLS.has(call.name) || !result || result.success !== true) {
            continue;
        }

        const target =
            (call.arguments && (call.arguments.path || call.arguments.file)) ||
            result.path ||
            null;

        if (typeof target === "string" && target.trim() !== "") {
            paths.push(target.trim());
        }
    }

    return paths;
}


/* the step text a written path can match against */
function stepText(step) {

    return `${step.title || ""} ${step.evidence || ""}`.toLowerCase();
}


function pathVariants(written) {

    const base = path.basename(written);
    const variants = new Set([written.toLowerCase(), base.toLowerCase()]);

    if (base.length >= MIN_PATH_CHARS) {
        variants.add(base.toLowerCase());
    }

    return [...variants].filter(
        candidate => candidate.length >= MIN_PATH_CHARS
    );
}


function matchesStep(written, step) {

    const text = stepText(step);

    return pathVariants(written).some(
        candidate => text.includes(candidate)
    );
}


/*
| Returns the ids of open steps that every written path points at, or null
| when the evidence is ambiguous (no plan, nothing open, zero or several
| candidates).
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
| Called from the main agent's tool-result path. Marks the matched step done
| and returns what happened, or null when nothing matched.
*/
function syncAfterTools({ toolCalls, results, events, logLine }) {

    const paths = writtenPaths(toolCalls, results);

    if (paths.length === 0) {
        return null;
    }

    let plan;

    try {
        plan = PlanRepository.loadPlan();
    } catch (error) {
        logLine?.(null, `Plan progress sync skipped: ${error.message}`);
        return null;
    }

    const step = matchedStep(plan, paths);

    if (!step) {
        return null;
    }

    const target = PlanModel.allSteps(plan).find(item => item.id === step.id);

    if (!target || (target.status !== "pending" && target.status !== "in_progress")) {
        return null;
    }

    target.status = "done";
    target.evidence = `Auto-synced from tool output: ${paths.join(", ")}`;
    target.updated_at = new Date().toISOString();

    PlanRepository.savePlan(plan);

    events.emit("plan:step_synced", {
        step: target.id,
        title: target.title || null,
        files: paths
    });

    logLine?.(
        null,
        `Plan step ${target.id} marked done from tool output (${paths.join(", ")}).`
    );

    return { step: target.id, files: paths };
}


/*
| One call from the main agent's tool-result path: the progress sync above,
| plus the RT-17/R4 direct-write warning. Errors are swallowed here, the
| way the tools path treats every best-effort side quest.
*/
function observeToolResults({ h, scope, toolCalls, results, progress }) {

    try {

        syncAfterTools({ toolCalls, results, events: h.events, logLine: h.logLine });

    } catch (syncError) {

        h.logLine(scope, `Plan progress sync failed: ${syncError.message}`);
    }

    if (progress.mainWriteWarned) {
        return;
    }

    const directWrites = toolCalls.filter(
        call => WRITE_TOOLS.has(call.name)
    );

    if (directWrites.length === 0) {
        return;
    }

    const planSummary = h.currentPlanSummary();

    if (!planSummary.exists || (planSummary.pending + planSummary.in_progress) <= 1) {
        return;
    }

    progress.mainWriteWarned = true;

    h.logLine(
        scope,
        "Main wrote project files directly while the plan has open implementation steps; delegating implementation to sub-agents is expected."
    );

    h.events.emit("run:main_direct_write", {
        agent: "main_agent",
        tools: directWrites.map(call => call.name),
        open_steps: planSummary.pending + planSummary.in_progress
    });
}


module.exports = {
    matchedStep,
    observeToolResults,
    writtenPaths
};
