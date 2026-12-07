"use strict";

/*
|--------------------------------------------------------------------------
| Run State (EXECUTION_PLAN Phase 16)
|--------------------------------------------------------------------------
|
| Progress counters and the notices the loop feeds back to the model.
| Pure against the bound host (settings only).
|--------------------------------------------------------------------------
*/

const { host } = require("./engineContext");
/* the same write-tool list and path reading the plan progress sync uses */
const WriteTools = require("./WriteTools");


function isUnfinishedFinal(action, progress) {

    if (action.action !== "final") {
        return false;
    }

    if (action.error) {
        return false;
    }

    return (
        progress.tools === 0 &&
        progress.delegations === 0
    );
}


function failureSignature(results) {

    const failures =
        results.filter(
            result => !result.success
        );

    if (
        failures.length === 0 ||
        failures.length !== results.length
    ) {

        return null;
    }

    return failures
        .map(
            result =>
                `${result.name}:${
                    (result.error && result.error.message) || ""
                }`
        )
        .sort()
        .join("|");
}


function trackRepeatedFailure(progress, results) {

    const signature =
        failureSignature(results);

    if (!signature) {

        progress.lastFailure = null;
        progress.repeats = 0;

        return 0;
    }

    if (signature === progress.lastFailure) {

        progress.repeats = (progress.repeats || 0) + 1;

    } else {

        progress.lastFailure = signature;
        progress.repeats = 1;
    }

    return progress.repeats;
}


function wrapUpMessage(remainingMs, planSummary) {

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type: "runtime_notice",

                notice: "budget_almost_spent",

                remaining_ms: remainingMs,

                max_run_ms:
                    host().settings.get("MAX_RUN_MS"),

                plan:
                    planSummary && planSummary.exists
                        ? {
                            done: planSummary.done,
                            open:
                                planSummary.pending +
                                planSummary.in_progress,
                            next_step: planSummary.next_step
                        }
                        : null,

                instruction:
                    "The run is nearly out of time. Do not start new work and do not call another tool unless it takes seconds. Return action final now: report what was actually done and verified, what remains, and the next concrete step. Record any finished step in the plan first if that costs one quick call."
            })
    };
}


function loopNoticeMessage(signature, repeats) {

    const pathGuessLoop =
        /does not exist/i.test(signature || "");

    const writeTool =
        (signature || "").match(/(?:^|\|)(fs_write|fs_edit|apply_patch):/i)?.[1]?.toLowerCase();

    const missingContent =
        /content/i.test(signature || "");

    const writeGuidance =
        writeTool === "fs_write"
            ? missingContent
                ? ' For fs_write, content is required and must be the full text as a string. Example: {"path":"src/file.js","content":"<file body>"}. Write one file per call and keep each chunk at or below 32 KB or 200 lines. Use mode "overwrite" for the first chunk and mode "append" for later chunks. Set deduplicate=true and deduplicate_overlap to the exact number of chunk bytes already present at EOF when retrying an append; read the file tail first.'
                : ' For fs_write, write one file per call and keep each chunk at or below 32 KB or 200 lines. Use mode "overwrite" for the first chunk and mode "append" for later chunks. Set deduplicate=true with deduplicate_overlap equal to the exact chunk bytes already present at EOF; read the file tail first.'
            : writeTool === "fs_edit"
                ? " For fs_edit, read the target file and use an exact old_text block with enough context; set expected_replacements when the block occurs more than once. Read the file back after the edit."
                : writeTool === "apply_patch"
                    ? " For apply_patch, use a strict unified diff with every target path listed. Keep hunks small, then read the changed files and run the relevant tests."
                    : "";

    const detail =
        "The same call failed the same way several times, so repeating it will not help. Read the error text literally and change something concrete: fix the argument it complains about, use a different tool, or split the work. If the error mentions a dependency reference, note that ${...} inside file content is treated as literal text only when it does not name a call in the same action, so rename the call id or escape the sequence as ${...}."

        + writeGuidance

        + (pathGuessLoop
            ? " The repeated error is \"does not exist\": you are guessing a path. Do not keep probing guessed paths. Discover the real layout once with fs_list, fs_tree or search_start, and read only a path a tool result actually confirmed."
            : "");

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type:
                    "runtime_notice",

                notice:
                    "repeated_failure",

                repeats,

                failure:
                    signature,

                detail
            })
    };
}


/*
| R34: when the continuation gate keeps a run going, the final answer the
| model just produced is still delivered as an interim response before the
| run continues, so a plan the user asked for is never silently swallowed.
*/

function emitInterimFinal(h, message, action, openSteps, attempt) {

    h.events.emit("run:interim_final", {
        agent: "main_agent",
        response: message.content ?? JSON.stringify(action),
        open_steps: openSteps,
        attempt
    });
}


function planContinuationMessage(summary, remainingMs) {

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type:
                    "runtime_notice",

                notice:
                    "plan_incomplete",

                progress: {
                    done:
                        summary.done,

                    open:
                        summary.pending + summary.in_progress,

                    blocked:
                        summary.blocked,

                    total:
                        summary.steps
                },

                next_step:
                    summary.next_step,

                run_remaining_ms:
                    Math.max(0, remainingMs),

                detail:
                    "The plan still has open steps and this run still has budget, so the work is not finished. Continue with the next step: do it, verify it, record it with plan_update, and only then move on. Stop early only if you are blocked by something a tool cannot reach, in which case mark the step blocked and return final with error.code NEEDS_INPUT."
            })
    };
}


function nudgeMessage({
    iteration,
    maxIterations,
    remainingMs
}) {

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type:
                    "runtime_notice",

                notice:
                    "unfinished_run",

                detail:
                    "You returned a final answer without executing a single tool or delegation, so nothing in the workspace was inspected or changed. If the objective needs work, start it now: choose the next unfinished piece yourself, use the tools, verify the result, and report what you actually did. If you are genuinely blocked by a decision only the user can make, return final again with error.code set to NEEDS_INPUT and the specific question.",

                budget: {
                    iteration,

                    iterations_remaining:
                        maxIterations - iteration,

                    run_remaining_ms:
                        Math.max(0, remainingMs)
                }
            })
    };
}


function delegationHintMessage(planSummary, remainingAgents) {

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type: "runtime_notice",

                notice: "delegation_available",

                agents_remaining: remainingAgents,

                open_steps:
                    planSummary.pending + planSummary.in_progress,

                assigned_steps:
                    planSummary.assigned_open_steps || [],

                instruction:
                    (planSummary.assigned_open_steps || []).length > 0
                        ? `The plan already assigns open work to agent profiles: ${
                            planSummary.assigned_open_steps
                                .map(step => `${step.id} → ${step.agent}`)
                                .join(", ")
                        }. Delegate independent assigned steps to those exact profiles in one action instead of continuing alone. Keep only sequential work that depends on state you hold.`
                        : "You have been working alone while the plan still has open steps and the whole agent budget is unspent. Steps that do not depend on each other can run at the same time, each in its own context: hand them to sub-agents in one delegate action, and keep for yourself only what depends on state you hold. If the remaining work really is one sequential thread, say so in your next answer and carry on."
            })
    };
}


function shouldHintDelegation(progress, planSummary, agentDefinition) {

    const h = host();

    const after =
        h.settings.get("DELEGATION_NUDGE_AFTER");

    if (
        after === 0 ||
        !h.mayDelegate(agentDefinition) ||
        progress.delegations > 0 ||
        (progress.delegationHints || 0) >=
            h.settings.get("MAX_DELEGATION_NUDGES")
    ) {
        return false;
    }

    if (progress.tools < after) {
        return false;
    }

    if (
        !planSummary.exists ||
        planSummary.pending + planSummary.in_progress < 2
    ) {
        return false;
    }

    return h.remainingAgentBudget() >= 2;
}


/*
| Plan P4: a direct answer ("say hi") is returned as it is. Handing a
| no-work final back is kept only where more work is really expected: an
| open plan or AUTO_CONTINUE in the main run. MAX_EMPTY_FINAL_NUDGES (0 by
| default) still applies everywhere when an operator raises it.
*/
function emptyFinalNudgeLimit(h, ctx) {

    const configured = h.settings.get("MAX_EMPTY_FINAL_NUDGES");

    if (ctx.kind !== "main") {
        return configured;
    }

    let openPlan = false;

    try {
        const summary = h.currentPlanSummary();
        openPlan = Boolean(summary && summary.exists && summary.pending + summary.in_progress > 0);
    } catch {
        openPlan = false;
    }

    return openPlan || h.settings.get("AUTO_CONTINUE") === true
        ? Math.max(configured, 1)
        : configured;
}

/*
| RT-17 (R4, R15, R35): the orchestrator coordinates, the implementation
| sub-agents write the project files. When Main writes project files
| directly while the plan has open steps assigned to agent profiles, the
| runtime says so once per run, as a runtime_notice.
*/

function directProjectWrites(results, toolCalls) {

    return WriteTools.writtenPaths(toolCalls || [], results || []);
}


function mainWriteNoticeMessage(written, planSummary) {

    const assigned =
        (planSummary && planSummary.assigned_open_steps) || [];

    const assignedText = assigned.length > 0
        ? `Open steps already assigned to agent profiles: ${
            assigned.map(step => `${step.id} → ${step.agent}`).join(", ")
        }.`
        : "Open plan steps should be handed to the agent profiles that own them.";

    return {
        role: "user", runtime: true,

        content:
            JSON.stringify({
                type: "runtime_notice",

                notice: "main_direct_write",

                written: written.slice(0, 8),

                assigned_open_steps: assigned,

                instruction:
                    `You (the orchestrator) wrote project files directly: ${
                        written.slice(0, 8).join(", ")
                    }. Project implementation files belong to the sub-agent profile that owns the step; your job is to decompose, delegate, verify and record evidence. ${
                        assignedText
                    } Delegate the owning step in one delegate action, or keep orchestrating after this one exception if the write was coordination plumbing (a plan or scratch file), not project implementation.`
            })
    };
}


function shouldNoticeMainDirectWrite(progress, planSummary, agentDefinition) {

    const h = host();

    if (!h.mayDelegate(agentDefinition)) {
        return false;
    }

    if ((progress.mainWriteNotices || 0) >= 1) {
        return false;
    }

    return Boolean(
        planSummary &&
        planSummary.exists &&
        planSummary.pending + planSummary.in_progress > 0
    );
}


/* One-call hook for the tool loop: null when there is nothing to add. */
function noticeMainDirectWrite(progress, agentDefinition, results, planSummary, toolCalls) {

    if (!shouldNoticeMainDirectWrite(progress, planSummary, agentDefinition)) {
        return null;
    }

    const written = directProjectWrites(results, toolCalls);

    if (written.length === 0) {
        return null;
    }

    progress.mainWriteNotices = 1;

    return mainWriteNoticeMessage(written, planSummary);
}

module.exports = {
    emptyFinalNudgeLimit,
    isUnfinishedFinal,
    failureSignature,
    trackRepeatedFailure,
    wrapUpMessage,
    loopNoticeMessage,
    planContinuationMessage,
    emitInterimFinal,
    nudgeMessage,
    delegationHintMessage,
    shouldHintDelegation,
    noticeMainDirectWrite
};
