"use strict";

/*
|--------------------------------------------------------------------------
| Run limits
|--------------------------------------------------------------------------
|
| Time left in a run, the cancellation checks every step makes, the abort
| signal of a model request and the budget of spawned agents.
|
| Part of the runtime's composition root (agent/agent.js): the factory reads
| what it needs from `host`, which agent.js and the earlier factories have
| filled in, and returns what the rest of the runtime uses.
*/

const settings = require("../config");
const events = require("../events");
const { AsyncResource } = require("node:async_hooks");


module.exports = function createRunLimits(host) {

    /* set up by a later factory, so looked up when called */
    const cancelRun = (...args) => host.cancelRun(...args);
    const currentAgentBudget = (...args) => host.currentAgentBudget(...args);
    const currentRun = (...args) => host.currentRun(...args);
    const runDeadlineAt = (...args) => host.runDeadlineAt(...args);

    function runRemainingMs() {

        const deadline = runDeadlineAt();

        if (!deadline) {
            return settings.get("MAX_RUN_MS");
        }

        const remaining = deadline - Date.now();
        const maxRunMs = deadline - (currentRun().started_at || Date.now());

        if (
            remaining > 0 &&
            maxRunMs > 0 &&
            remaining <= maxRunMs * 0.2 &&
            !currentRun().budget_warning_sent
        ) {
            currentRun().budget_warning_sent = true;
            events.emit("run:budget_warning", {
                agent: "main_agent",
                run_id: currentRun().id,
                max_run_ms: maxRunMs,
                remaining_ms: remaining,
                elapsed_ms: runElapsedMs()
            });
        }

        return remaining;
    }


    function isRunCancelled() {

        return Boolean(
            currentRun().controller &&
            currentRun().controller.signal.aborted
        );
    }


    function runElapsedMs() {

        return currentRun().started_at
            ? Date.now() - currentRun().started_at
            : 0;
    }


    /*
    | A stopped run has to say which limit stopped it and how much of it was
    | spent, otherwise "cancelled" reads like a bug rather than a budget.
    */

    function budgetSentence() {

        /* P3-05: the dollar cap, with what was spent */
        if (currentRun().cancelled_reason === "cost_cap" && currentRun().cost) {

            const spent = currentRun().cost.snapshot(settings.get("MAX_RUN_COST_USD"));

            return `the cost cap of $${spent.max_cost_usd} was reached: $${
                spent.cost_usd.toFixed(4)
            } spent on ${spent.requests} model request(s) (${spent.prompt_tokens} input, ${spent.completion_tokens} output tokens)`;
        }

        /* plan P6: the token budget, with what was spent */
        if (currentRun().cancelled_reason === "token_cap" && currentRun().cost) {

            const spent = currentRun().cost.snapshot(settings.get("MAX_RUN_COST_USD"));

            return `the token budget of ${settings.get("RUN_MAX_TOKENS")} (RUN_MAX_TOKENS) was reached: ${
                spent.prompt_tokens + spent.completion_tokens
            } tokens on ${spent.requests} model request(s) (${spent.prompt_tokens} input, ${spent.completion_tokens} output${
                spent.estimated_tokens > 0 ? `; ${spent.estimated_tokens} estimated where the endpoint sent no usage` : ""
            })`;
        }

        if (currentRun().inHook) {

            return `the ${currentRun().hook_phase || "hook"} budget of ${
                settings.get("HOOK_TIMEOUT_MS")
            } ms (HOOK_TIMEOUT_MS) was spent`;
        }

        return `the run budget of ${
            runDeadlineAt() - (currentRun().started_at || Date.now())
        } ms (MAX_RUN_MS) was spent after ${runElapsedMs()} ms`;
    }


    /* a limit the operator set (time, dollars, tokens), not a stop button */
    const BUDGET_REASONS = new Set(["deadline", "cost_cap", "token_cap"]);

    function budgetError(message) {
        return Object.assign(new Error(message), { code: "BUDGET_EXCEEDED" });
    }

    function assertRunActive(what) {

        if (isRunCancelled()) {

            const reason = currentRun().cancelled_reason;
            const message =
                `Run cancelled${reason ? ` (${reason})` : ""}: ${what}${
                    BUDGET_REASONS.has(reason) ? ` — ${budgetSentence()}` : ""
                }`;

            throw BUDGET_REASONS.has(reason) ? budgetError(message) : new Error(message);
        }

        if (runRemainingMs() <= 0) {

            cancelRun("deadline");

            throw budgetError(
                `Run stopped at ${what}: ${budgetSentence()}`
            );
        }
    }


    /*
    | A per-request signal that fires on the request timeout, the run
    | deadline, or an explicit cancellation, whichever comes first.
    */

    function createRequestSignal(timeoutOverride) {

        const controller =
            new AbortController();

        const explicitBudget = Number(timeoutOverride) > 0;
        const requestCeiling =
            timeoutOverride ||
            settings.get("MAX_REQUEST_MS") ||
            Infinity;
        const ceilingIsRaw =
            explicitBudget || settings.get("MODEL_STREAM") !== true;
        const run = currentRun();
        const runSignal = run.controller?.signal;
        const managed = typeof run.refreshBudgetTimer === "function";
        const requestStartedAt = Date.now();
        const state = { reason: null };
        let timer = null;
        let boundedByRun = false;
        let timeoutMs = 0;

        function scheduleTimeout() {
            if (controller.signal.aborted) return;
            clearTimeout(timer);
            const runRemaining = runRemainingMs();
            const remainingMs = managed && !run.inHook ? Infinity : runRemaining;
            const requestRemaining = ceilingIsRaw ? requestCeiling - (Date.now() - requestStartedAt) : Infinity;
            boundedByRun = remainingMs <= requestRemaining && remainingMs !== Infinity;
            if (requestRemaining === Infinity && remainingMs === Infinity) return;
            timeoutMs = Math.max(
                1,
                Math.min(
                    requestRemaining,
                    remainingMs,
                    2147483647
                )
            );
            timer = setTimeout(() => {
                if (boundedByRun && runRemainingMs() > 0) return scheduleTimeout();
                state.reason = boundedByRun
                    ? budgetSentence()
                    : `request timed out after ${timeoutMs} ms (MAX_REQUEST_MS)`;
                if (boundedByRun) cancelRun(run.inHook && managed ? "hook deadline" : "deadline");
                controller.abort();
            }, timeoutMs);
        }

        const onSettingsChange = AsyncResource.bind(({ key }) => {
            if (["MAX_RUN_MS", "MAX_RUN_MS_PER_STEP", "MAX_RUN_MS_CAP"].includes(key)) {
                scheduleTimeout();
            }
        });

        settings.bus.on("change", onSettingsChange);
        scheduleTimeout();

        const onRunAbort = () => {

            /*
            | A deadline is a budget, not a mystery, so the reason carries
            | the limit and what was spent rather than the word "deadline".
            */

            state.reason =
                BUDGET_REASONS.has(run.cancelled_reason)
                    ? budgetSentence()
                    : `run cancelled (${
                        run.cancelled_reason || "unknown"
                    })`;

            controller.abort();
        };

        if (runSignal) {

            if (runSignal.aborted) {
                onRunAbort();
            } else {

                runSignal.addEventListener(
                    "abort",
                    onRunAbort,
                    {
                        once: true
                    }
                );
            }
        }

        return {
            signal:
                controller.signal,

            get reason() {
                return state.reason;
            },

            release() {

                clearTimeout(timer);
                settings.bus.off("change", onSettingsChange);

                runSignal?.removeEventListener("abort", onRunAbort);
            }
        };
    }


    /*
    |--------------------------------------------------------------------------
    | Agent Budget
    |--------------------------------------------------------------------------
    |
    | max_total_agents caps how many sub-agents a single run may spawn,
    | across every depth and branch of the delegation tree.
    |--------------------------------------------------------------------------
    */

    const AGENT_BUDGET = {
        spawned: 0
    };


    function resetAgentBudget() {

        currentAgentBudget().spawned = 0;
    }


    function remainingAgentBudget() {

        return Math.max(
            0,
            settings.get("MAX_TOTAL_AGENTS") - currentAgentBudget().spawned
        );
    }


    function consumeAgentBudget(
        agentName
    ) {

        currentAgentBudget().spawned++;

        if (
            currentAgentBudget().spawned >
            settings.get("MAX_TOTAL_AGENTS")
        ) {

            throw new Error(
                `Total agent budget exceeded (${settings.get("MAX_TOTAL_AGENTS")}) while starting "${agentName}".`
            );
        }
    }


    return {
        AGENT_BUDGET,
        assertRunActive,
        consumeAgentBudget,
        createRequestSignal,
        isRunCancelled,
        remainingAgentBudget,
        resetAgentBudget,
        runElapsedMs,
        runRemainingMs
    };
};
