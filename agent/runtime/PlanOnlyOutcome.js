"use strict";


function runEndPayload({
    run,
    planMode,
    finalAction,
    finalized,
    mismatch,
    maxRunCostUsd
}) {

    const planned =
        Boolean(planMode && !finalAction.error);

    if (planned && run) {
        run.planned = true;
    }

    return {
        action: finalAction,
        status: finalAction.error ? "failed" : planned ? "planned" : "completed",
        plan_mode: planMode || undefined,
        goal: run && run.goalStatus ? run.goalStatus : undefined,
        cost: run && run.cost ? run.cost.snapshot(maxRunCostUsd) : undefined,
        hooks: finalized.report || undefined,
        claim_mismatch: mismatch || undefined,
        ok: !finalAction.error
    };
}


module.exports = { runEndPayload };
