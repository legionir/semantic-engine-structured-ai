"use strict";

/*
|--------------------------------------------------------------------------
| Wind Down (RT-15, R10/R25)
|--------------------------------------------------------------------------
|
| A run cut by its budget (deadline, cost cap, token cap) must never end
| with an empty answer. The loop already asks for a final answer while
| there is still wrap-up time (RUN_WRAPUP_MS); this module is the last
| resort for the case the budget lands mid-request anyway: it turns the
| budget error into a final action that reports what was actually done
| and what remains, so the user always receives a real answer.
|--------------------------------------------------------------------------
*/

const BUDGET_REASONS = new Set(["deadline", "cost_cap", "token_cap"]);


function isBudgetError(error) {

    return Boolean(
        error &&
        (
            BUDGET_REASONS.has(error.cancelledReason) ||
            error.code === "BUDGET_EXCEEDED"
        )
    );
}


/* the plan lines the summary reports, or null without a plan */
function planLines(summary) {

    if (!summary || !summary.exists) {
        return null;
    }

    const open = (summary.pending || 0) + (summary.in_progress || 0);

    return {
        done: summary.done || 0,
        open,
        next_step: summary.next_step?.title || null
    };
}


/*
| The final action a budget-stopped run delivers instead of dying quietly.
| The stop_reason keeps the CLI's budget exit code and the UI's explanation
| working exactly as for a thrown budget error.
*/
function windDownAction(error, host) {

    const reason = error.cancelledReason || "deadline";

    const currentRun = host.currentRun ? host.currentRun() : {};

    const spent = currentRun.cost && typeof currentRun.cost.snapshot === "function" && host.settings
        ? currentRun.cost.snapshot(host.settings.get("MAX_RUN_COST_USD"))
        : null;

    const plan = planLines(host.currentPlanSummary ? host.currentPlanSummary() : null);

    const parts = [
        `The run stopped because ${reason === "deadline" ? "its time budget ran out" : reason === "cost_cap" ? "its cost cap was reached" : "its token budget was spent"}.`,
        spent
            ? `Spent so far: $${Number(spent.cost_usd || 0).toFixed(4)} on ${spent.requests || 0} model request(s).`
            : null,
        plan
            ? `Plan progress: ${plan.done} step(s) done, ${plan.open} open${plan.next_step ? `; next: ${plan.next_step}` : ""}.`
            : null,
        typeof error.message === "string" && error.message
            ? error.message
            : null,
        "Work completed before the stop is in the workspace; nothing after the stop was executed. Continue with a new run to finish the remaining work."
    ].filter(Boolean);

    return {
        version: "1.0",
        action: "final",
        response: {
            type: "text",
            content: parts.join(" ")
        },
        stop_reason: reason,
        wind_down: true
    };
}


module.exports = { BUDGET_REASONS, isBudgetError, windDownAction };
