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


/* "its time budget ran out", for the answer and the terminal's one-liner */
function reasonPhrase(reason) {

    return reason === "cost_cap"
        ? "its cost cap was reached"
        : reason === "token_cap"
            ? "its token budget was spent"
            : "its time budget ran out";
}


/*
| The one line a terminal prints on stderr for a wind-down (review #19):
| the reason only; the answer itself already went to stdout once.
*/
function stderrNotice(action) {

    const reason = (action && action.stop_reason) || "deadline";
    const detail = action && typeof action.stop_detail === "string" && action.stop_detail
        ? ` ${action.stop_detail}`
        : "";

    return `agent: run stopped early because ${reasonPhrase(reason)} (${reason}).${detail} The answer above is its wind-down summary.`;
}


/*
| The budget sentence the runtime wrote for the user (run-limits'
| budgetSentence: "the token budget of 10000 (RUN_MAX_TOKENS) was reached:
| …"), picked out of the error by its own fixed wording. Nothing else of the
| error reaches the answer: not the "Run cancelled (reason): model request"
| prefix, not a hook report appended below it, and not the text of
| whatever exception the abort surfaced as (an AbortError, a socket error).
*/
const BUDGET_SENTENCE = new RegExp([
    "the run budget of \\d+ ms \\(MAX_RUN_MS\\) was spent after \\d+ ms",
    "the cost cap of \\$[\\d.]+ was reached: [^\\n]*",
    "the token budget of \\d+ \\(RUN_MAX_TOKENS\\) was reached: [^\\n]*",
    "the [\\w-]+ budget of \\d+ ms \\(HOOK_TIMEOUT_MS\\) was spent"
].join("|"));

function budgetDetail(error) {

    if (!error || typeof error.message !== "string") {
        return null;
    }

    const match = BUDGET_SENTENCE.exec(error.message.split(/\n\s*\n/)[0]);

    if (!match) {
        return null;
    }

    const text = match[0].trim().replace(/[.\s]+$/, "");

    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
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

    const detail = budgetDetail(error);

    const plan = planLines(host.currentPlanSummary ? host.currentPlanSummary() : null);

    const parts = [
        `The run stopped because ${reasonPhrase(reason)}.`,
        spent
            ? `Spent so far: $${Number(spent.cost_usd || 0).toFixed(4)} on ${spent.requests || 0} model request(s).`
            : null,
        plan
            ? `Plan progress: ${plan.done} step(s) done, ${plan.open} open${plan.next_step ? `; next: ${plan.next_step}` : ""}.`
            : null,
        detail,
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
        ...(detail ? { stop_detail: detail } : {}),
        wind_down: true
    };
}


module.exports = { BUDGET_REASONS, budgetDetail, isBudgetError, reasonPhrase, stderrNotice, windDownAction };
