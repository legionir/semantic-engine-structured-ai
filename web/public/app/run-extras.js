/*
|--------------------------------------------------------------------------
| Run quality state (roadmap P3-03, P3-05, P3-09)
|--------------------------------------------------------------------------
|
| The part of the event reducer for the agent-quality events, kept apart
| from runtime-state.js: whether the run on screen was stopped by its
| dollar cap (run:cost_cap; the running cost itself is not shown), its goal
| verdict (run:goal), whether its plan waits for approval (run:status with
| plan_mode), the latest task snapshot (run:snapshot), how full the main
| agent's last request was against its model's context window (run:cost,
| when the window is known) and an endpoint that refused part of the
| request (endpoint:degraded). Pure: state in, regions out.
*/

export function reduceRunExtras(state, event, regions) {

    switch (event.type) {

        case "run:start":
            state.costCap = null;
            state.runGoal = null;
            state.planReady = null;
            regions.add("quality");
            break;

        case "run:cost_cap":
            state.costCap = { max_cost_usd: event.max_cost_usd, max_tokens: event.limit === "tokens" ? event.max_tokens : null };
            regions.add("quality");
            break;

        case "run:goal":
            state.runGoal = { goal: event.goal, met: event.met, reason: event.reason, outcome: event.outcome };
            regions.add("quality");
            break;

        case "run:status":
            if (event.status !== "running") {
                state.planReady =
                    event.plan_mode === true && (event.status === "planned" || event.status === "done")
                        ? { turn_id: event.turn_id || null, project_id: event.project_id || null }
                        : null;
                regions.add("quality");
            }
            break;

        case "run:cost":
            if ((event.agent || "main_agent") === "main_agent" && (event.role || "MAIN") === "MAIN" && event.context_window_tokens > 0) {
                state.contextUsage = { tokens: event.prompt_tokens || 0, window: event.context_window_tokens };
                regions.add("quality");
            }
            break;

        case "endpoint:degraded":
            state.endpointDegraded = { model: event.model || "", reason: event.reason || "", dropped: event.dropped || "" };
            regions.add("quality");
            break;

        case "session:cleared":
        case "session:switched":
            state.contextUsage = null;
            regions.add("quality");
            break;

        case "run:snapshot":
            if (event.phase === "after") {
                state.lastSnapshot = { run_id: event.run_id, project_id: event.project_id || null };
                regions.add("quality");
            }
            break;

        default:
            break;
    }
}

