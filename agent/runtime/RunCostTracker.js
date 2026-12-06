"use strict";

/*
|--------------------------------------------------------------------------
| Run cost tracking (roadmap P3-05)
|--------------------------------------------------------------------------
|
| Every model response's usage is priced (ModelPricing) and added to the
| run's RunCost. Each addition is published as run:cost, so the console
| shows a live per-run figure; the response that reaches the cap emits
| run:cost_cap once and cancels the run with reason "cost_cap", which
| makes the next step stop with a sentence naming the cap and the spend.
|
| Plan P6: RUN_MAX_TOKENS caps input plus output tokens the same way
| (reason "token_cap", a run:cost_cap event with max_tokens). A response
| without usage (many local servers) is counted from an estimate of the
| request and the answer, so the budget holds for unpriced models too.
|--------------------------------------------------------------------------
*/

const settings = require("../config");
const { costOf } = require("../providers/ModelPricing");
const { RunCost } = require("./RunBudget");
const { estimateTokens, estimateRequestTokens, estimateRequestSections } = require("../providers/TokenCounter");
const ModelWindows = require("../providers/ModelWindows");


/* the context window of a role's model (the one the context manager uses), 0 when unknown */
function contextWindowOf(role, model) {

    const key = ["MAIN", "L1", "L2", "L3", "SUMMARY"].includes(role) ? role : "MAIN";

    return Number(settings.get(`ENDPOINT_${key}_CONTEXT_TOKENS`) || settings.get("CONTEXT_WINDOW_TOKENS") || ModelWindows.windowOf(model)) || 0;
}


/* what an answer without usage probably cost, in tokens */
function estimatedUsage(request, response) {

    const message = response && Array.isArray(response.choices) && response.choices[0] ? response.choices[0].message || {} : {};
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const answer = [
        typeof message.content === "string" ? message.content : JSON.stringify(message.content || ""),
        message.reasoning_content || message.reasoning || "",
        ...calls.map(call => `${call.function?.name || ""} ${call.function?.arguments || ""}`)
    ].join("\n");

    return { prompt_tokens: estimateRequestTokens(request || {}), completion_tokens: estimateTokens(answer) };
}


function createUsageRecorder({ events, currentRun, cancelRun, logLine = () => {} }) {

    /* the token budget: once per run, like the dollar cap */
    function checkTokens(run, agent) {

        const maxTokens = settings.get("RUN_MAX_TOKENS");

        if (run.cost.tokenCapReached || !run.cost.tokensReached(maxTokens)) {
            return;
        }

        run.cost.tokenCapReached = true;

        const totals = run.cost.snapshot(settings.get("MAX_RUN_COST_USD"));

        events.emit("run:cost_cap", {
            run_id: run.id || null,
            project_id: run.projectId || null,
            limit: "tokens",
            max_tokens: maxTokens,
            ...totals
        });

        logLine(agent, `Token budget reached: ${totals.prompt_tokens + totals.completion_tokens} of ${maxTokens} tokens; stopping the run.`);

        cancelRun("token_cap");
    }

    /*
    | Returns the response's tokens (the provider's, or an estimate when it
    | sent none) for every request, so request:end and the usage log carry
    | them; only a request inside a run is charged to that run's budget.
    */
    return function recordUsage({ model, provider, usage, agent = "main_agent", role = "MAIN", request = null, response = null } = {}) {

        /* An endpoint that answers `usage: {prompt_tokens: 0, ...}` (some
           proxies do) has reported nothing: an all-zero usage counts as
           absent, so the request is estimated instead of showing 0 tokens
           on the execution card and in the usage log. */
        const reported = Boolean(
            usage &&
            typeof usage === "object" &&
            (Number(usage.prompt_tokens) > 0 ||
                Number(usage.completion_tokens) > 0 ||
                Number(usage.input_tokens) > 0 ||
                Number(usage.output_tokens) > 0)
        );
        const entry = reported ? costOf(model, usage) : null;
        const estimate = reported ? null : estimatedUsage(request, response);
        const sections = request && typeof request === "object" ? estimateRequestSections(request) : null;
        const tokens = {
            model: model || null,
            provider: provider || settings.get("AGENT_PROVIDER") || null,
            prompt_tokens: reported ? entry.prompt_tokens : estimate.prompt_tokens,
            completion_tokens: reported ? entry.completion_tokens : estimate.completion_tokens,
            cached_tokens: reported ? entry.cached_tokens || 0 : 0,
            reasoning_tokens: reported ? entry.reasoning_tokens || 0 : 0,
            estimated: !reported,
            context_window_tokens: contextWindowOf(role, model) || null,
            ...(sections ? { sections } : {})
        };

        const run = currentRun();

        /* only a run's own context counts: a request outside any run (a
           console review, a discussion) has no cap to charge */
        if (!run || !(run.cost instanceof RunCost)) {
            return tokens;
        }

        if (!reported) {
            run.cost.addEstimate(estimate.prompt_tokens, estimate.completion_tokens);
            checkTokens(run, agent);
            return tokens;
        }

        const settingCap = settings.get("MAX_RUN_COST_USD");
        const reached = run.cost.add(model, entry, settingCap);
        const totals = run.cost.snapshot(settingCap);

        events.emit("run:cost", {
            run_id: run.id || null,
            project_id: run.projectId || null,
            agent,
            role,
            model: model || null,
            prompt_tokens: entry.prompt_tokens,
            completion_tokens: entry.completion_tokens,
            cached_tokens: entry.cached_tokens,
            reasoning_tokens: entry.reasoning_tokens || 0,
            request_cost_usd: entry.cost_usd,
            priced: entry.priced,
            /* how full the request was: the console's context indicator */
            context_window_tokens: tokens.context_window_tokens,
            ...totals
        });

        if (reached && !run.cost.capReached) {

            run.cost.capReached = true;

            events.emit("run:cost_cap", {
                run_id: run.id || null,
                project_id: run.projectId || null,
                ...totals
            });

            logLine(agent, `Cost cap reached: $${totals.cost_usd.toFixed(4)} of $${totals.max_cost_usd}; stopping the run.`);

            cancelRun("cost_cap");
        }

        checkTokens(run, agent);

        return tokens;
    };
}


module.exports = { createUsageRecorder };
