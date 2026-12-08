"use strict";

/*
|--------------------------------------------------------------------------
| Token usage summary
|--------------------------------------------------------------------------
|
| The totals and groupings the Usage view shows for some usage records
| (persistence/UsageRepository): by model, by provider / model, by agent,
| by source and by UTC day. Every group carries its requests, tokens,
| estimated, failed and cancelled counts and its time to first byte.
| A request the user stopped (outcome "aborted") counts as cancelled,
| never as failed, so a Stop does not read as a provider error.
|--------------------------------------------------------------------------
*/

const count = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

const dayOf = at => (Number.isFinite(at) ? new Date(at) : new Date()).toISOString().slice(0, 10);


/* a request the user stopped; older lines kept it as failed with outcome "aborted" */
function isCancelled(record) {

    return record.cancelled === true || (record.failed === true && record.outcome === "aborted");
}


function addTo(group, record) {

    if (!Array.isArray(group._ttfb)) Object.defineProperty(group, "_ttfb", { value: [] });

    group.requests += 1;
    group.prompt_tokens += count(record.prompt_tokens);
    group.completion_tokens += count(record.completion_tokens);
    group.cached_tokens += count(record.cached_tokens);
    group.reasoning_tokens += count(record.reasoning_tokens);
    if (record.estimated) group.estimated += 1;

    /* RT-10: failures and latency travel with every grouping; M5-5: a
       request the user stopped is cancelled, not failed */
    if (isCancelled(record)) group.cancelled += 1;
    else if (record.failed) group.failed += 1;

    if (Number.isFinite(record.ttfb_ms)) {

        group.ttfb_samples += 1;
        group.ttfb_total_ms += record.ttfb_ms;
        group.ttfb_max_ms = Math.max(group.ttfb_max_ms, record.ttfb_ms);
        group._ttfb.push(record.ttfb_ms);
    }

    return group;
}


const emptyGroup = extra => {
    const group = {
        ...extra,
        requests: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        cached_tokens: 0,
        reasoning_tokens: 0,
        estimated: 0,
        failed: 0,
        cancelled: 0,
        ttfb_samples: 0,
        ttfb_total_ms: 0,
        ttfb_max_ms: 0
    };
    Object.defineProperty(group, "_ttfb", { value: [] });
    return group;
};


function withTtfbMedian(group) {
    const values = (group._ttfb || []).slice().sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    const median = values.length === 0 ? null : Math.round(
        values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
    );
    return { ...group, ttfb_median_ms: median };
}


function groupBy(records, keyOf, name) {

    const groups = new Map();

    for (const record of records) {
        const key = keyOf(record) || "unknown";
        if (!groups.has(key)) groups.set(key, emptyGroup({ [name]: key }));
        addTo(groups.get(key), record);
    }

    return [...groups.values()].map(withTtfbMedian).sort((a, b) =>
        (b.prompt_tokens + b.completion_tokens) - (a.prompt_tokens + a.completion_tokens));
}


/* where a request came from, in words the console shows */
function sourceOf(record) {

    if (record.agent === "reviewer") return "review";
    if (record.agent === "summariser") return "summary";
    if (record.run_id) return record.agent === "main_agent" ? "main agent" : "sub-agent";

    return "outside a task";
}


/* provider and model together, the phase-2 grouping (the totals above never change) */
function byProviderModel(records) {

    const groups = new Map();

    for (const record of records) {

        const provider = record.provider || "unknown";
        const model = record.model || "unknown";
        const key = `${provider} / ${model}`;

        if (!groups.has(key)) {
            groups.set(key, { ...emptyGroup({}), provider, model, provider_model: key });
        }

        addTo(groups.get(key), record);
    }

    return [...groups.values()].map(withTtfbMedian).sort((a, b) =>
        (b.prompt_tokens + b.completion_tokens) - (a.prompt_tokens + a.completion_tokens));
}


/* totals and groups of some records */
function summarize(records) {

    const totals = emptyGroup({});

    for (const record of records) addTo(totals, record);

    return {
        totals: {
            ...totals,
            ttfb_avg_ms:
                totals.ttfb_samples > 0
                    ? Math.round(totals.ttfb_total_ms / totals.ttfb_samples)
                    : null,
            ttfb_median_ms: withTtfbMedian(totals).ttfb_median_ms
        },
        by_model: groupBy(records, record => record.model, "model"),
        by_provider_model: byProviderModel(records),
        by_agent: groupBy(records, record => record.agent, "agent"),
        by_source: groupBy(records, sourceOf, "source"),
        by_day: groupBy(records, record => dayOf(record.at), "day").sort((a, b) => (a.day < b.day ? 1 : -1))
    };
}


module.exports = { summarize, isCancelled, dayOf };
