"use strict";

const budgetStops = new Set(["deadline", "cost_cap", "token_cap"]);
const persistenceError = Object.freeze({
    code: "CONVERSATION_SAVE_FAILED",
    message: "The run ended, but its conversation could not be saved. Its actions may already have taken effect.",
    retryable: false
});

function classifyTurn({ action, error, stopRequested, planMode }) {
    const stopReason = action?.stop_reason || error?.cancelledReason || null;
    if (stopRequested) return "cancelled";
    if (budgetStops.has(stopReason) || error?.code === "BUDGET_EXCEEDED" || stopReason === "failed") return "failed";
    if (stopReason || error?.code === "RUN_CANCELLED") return "cancelled";
    if (error || action?.error || !action?.response) return "failed";
    return planMode ? "planned" : "done";
}

/* This metadata belongs only to this invocation, never the ambient run. */
function turnOutcome(turnId, flags) {
    let runId = null;
    let planMode = flags?.planMode === true;
    return {
        track(id, _status, metadata) {
            runId = id;
            if (metadata?.planMode === true) planMode = true;
        },
        classify(input) {
            return classifyTurn({ ...input, planMode });
        },
        fields() {
            return { turn_id: turnId, ...(runId ? { run_id: runId } : {}) };
        },
        status(target, modelStatus, durability) {
            return { ...this.fields(), status: target.status, answer: target.answer, error: target.error,
                model_status: modelStatus, durability, ...(planMode ? { plan_mode: true } : {}) };
        }
    };
}

module.exports = { classifyTurn, turnOutcome, persistenceError };
