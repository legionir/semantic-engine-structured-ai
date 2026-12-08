"use strict";

/*
|--------------------------------------------------------------------------
| Token usage log
|--------------------------------------------------------------------------
|
| One short line per model request: when, who asked (the agent, a
| sub-agent, a discussion persona, the reviewer), which provider and
| model, how many
| input, output and cached tokens, whether the numbers are the provider's
| or an estimate (an endpoint that sends no usage), and how long it took.
|
| It is written from request:end, which every request carries, inside a
| run or not (a discussion, a console review, a direct chat). A project's
| requests land in its own data root, one file per UTC day:
|
|     <data root>/usage/YYYY-MM-DD.jsonl
|
| Lines are small and hold no prompt or answer text, so the console can
| read weeks of them quickly; USAGE_RETENTION_DAYS bounds the folder
| (persistence/Retention). Only tokens are kept, never a price.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const dataRoot = require("./DataRoot");
const AppendQueue = require("./AppendQueue");
const BestEffort = require("../runtime/BestEffort");
const { summarize } = require("./UsageSummary");

const privateFileMode = 0o600;
const privateDirMode = 0o700;

const LIMITS = Object.freeze({
    /* the most lines one read returns, newest first */
    maxRecords: 5000,
    /* the longest range one read scans, in days */
    maxDays: 3650,
    /* the most turns one "this conversation" read filters on */
    maxTurnIds: 200,
    dayMs: 24 * 60 * 60 * 1000
});

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;


function folder(root) {

    return path.join(root, "usage");
}


function dayOf(at) {

    const date = Number.isFinite(at) ? new Date(at) : new Date();

    return date.toISOString().slice(0, 10);
}


const count = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const text = (value, max = 200) => (typeof value === "string" && value !== "" ? value.slice(0, max) : null);

/* the estimated split of the input tokens, rounded, or null */
function sectionsOf(value) {

    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
    }

    const sections = {};

    for (const [name, tokens] of Object.entries(value)) {
        const rounded = Number.isFinite(tokens) ? Math.round(tokens) : 0;
        if (rounded > 0) sections[name] = rounded;
    }

    return Object.keys(sections).length > 0 ? sections : null;
}


/* the line kept for one request:end — answered, or failed with its outcome */
function recordOf(event) {

    if (!event || event.type !== "request:end") {
        return null;
    }

    const base = {
        at: Number.isFinite(event.at) ? event.at : Date.now(),
        project_id: text(event.project_id),
        run_id: text(event.run_id),
        turn_id: text(event.turn_id),
        agent: text(event.agent) || "main_agent",
        scope: text(event.scope),
        role: text(event.role, 20),
        provider: text(event.provider),
        model: text(event.model),
        duration_ms: count(event.duration_ms),
        ttfb_ms: count(event.ttfb_ms) || null
    };

    /* RT-10/R38: a request that never answered still counts — the usage
       view must not report 7 requests where 9 were actually sent. */
    if (!Number.isFinite(event.prompt_tokens)) {

        const outcome = text(event.outcome, 40);

        if (!outcome) {
            return null;
        }

        /* review #20: an answer from a provider that reports no usage (and
           whose tokens could not be estimated) is still a request sent:
           kept as a zero-token, estimated row so "requests" stays true */
        if (outcome === "answered") {

            return {
                ...base,
                prompt_tokens: 0,
                completion_tokens: 0,
                cached_tokens: 0,
                estimated: true,
                no_usage: true,
                sections: null
            };
        }

        /* M5-5: a request the user stopped is cancelled, not failed */
        if (outcome === "aborted") {
            return { ...base, cancelled: true, outcome, prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, estimated: false };
        }

        return {
            ...base,
            failed: true,
            outcome,
            prompt_tokens: 0,
            completion_tokens: 0,
            cached_tokens: 0,
            estimated: false
        };
    }

    return {
        ...base,
        prompt_tokens: count(event.prompt_tokens),
        completion_tokens: count(event.completion_tokens),
        cached_tokens: count(event.cached_tokens),
        ...(count(event.reasoning_tokens) > 0 ? { reasoning_tokens: count(event.reasoning_tokens) } : {}),
        estimated: event.estimated === true,
        sections: sectionsOf(event.sections)
    };
}


/* a request's project keeps its line; anything else the current root */
function rootOf(record) {

    return dataRoot.dataRootForProjectId(record.project_id) || dataRoot.currentRoot();
}


function ttfbStatsFromRecords(records, provider, model, limit = 40) {

    const samples = records
        .filter(record =>
            record.provider === provider &&
            record.model === model &&
            Number.isFinite(record.ttfb_ms) &&
            record.ttfb_ms > 0
        )
        .slice(0, limit)
        .map(record => record.ttfb_ms)
        .sort((a, b) => a - b);

    if (samples.length === 0) {
        return { samples: 0, median_ms: null, max_ms: null };
    }

    const middle = Math.floor(samples.length / 2);

    return {
        samples: samples.length,
        median_ms: Math.round(
            samples.length % 2
                ? samples[middle]
                : (samples[middle - 1] + samples[middle]) / 2
        ),
        max_ms: samples[samples.length - 1]
    };
}


function ttfbStats(provider, model) {

    const roots = [
        dataRoot.currentRoot(),
        dataRoot.defaultDataRoot()
    ];

    const records = read({
        roots: [...new Set(roots.filter(Boolean))],
        since: Date.now() - 30 * LIMITS.dayMs,
        limit: LIMITS.maxRecords
    }).records;

    return ttfbStatsFromRecords(records, provider, model);
}
function append(event) {

    const record = recordOf(event);

    if (!record) {
        return Promise.resolve(false);
    }

    let root;

    try {
        root = rootOf(record);
    } catch (error) {
        AppendQueue.report("usage", "the usage log", error);
        return Promise.resolve(false);
    }

    return AppendQueue.append(
        path.join(folder(root), `${dayOf(record.at)}.jsonl`),
        `${JSON.stringify(record)}\n`,
        { source: "usage", fileMode: privateFileMode, dirMode: privateDirMode }
    );
}


function listDays(root) {

    try {
        return fs.readdirSync(folder(root))
            .map(name => DAY_FILE.exec(name))
            .filter(Boolean)
            .map(match => match[1])
            .sort();
    } catch {
        return [];
    }
}


function readDay(root, day) {

    let content;

    try {
        content = fs.readFileSync(path.join(folder(root), `${day}.jsonl`), "utf8");
    } catch {
        return [];
    }

    const out = [];

    for (const line of content.split("\n")) {

        if (line.trim() === "") continue;

        /* a line cut by a crash parses to null; the others still count */
        const record = BestEffort.parseJson(line);
        if (record && Number.isFinite(record.at)) out.push(record);
    }

    return out;
}


/*
| The requests of some data roots (default: the console's default
| workspace) since `since` (ms), newest first, and their summary. A root
| named twice is read once.
*/
function read({ roots = [dataRoot.defaultDataRoot()], since = Date.now() - 7 * LIMITS.dayMs, until = Date.now(), limit = LIMITS.maxRecords, runId = null, turnIds = null } = {}) {

    const start = Math.max(Number(since) || 0, Date.now() - LIMITS.maxDays * LIMITS.dayMs);
    const end = Number(until) || Date.now();
    const first = dayOf(start);
    const last = dayOf(end);
    const records = [];
    const turns = Array.isArray(turnIds) && turnIds.length > 0 ? new Set(turnIds) : null;

    for (const root of [...new Set((roots || []).filter(Boolean))]) {

        for (const day of listDays(root)) {

            if (day < first || day > last) continue;

            for (const record of readDay(root, day)) {

                if (record.at < start || record.at > end) continue;

                /* RT-10/R38: "this run" — only one run's requests */
                if (runId && record.run_id !== runId) continue;

                /* M5-5: "this conversation" — only the requests of its turns */
                if (turns && !turns.has(record.turn_id)) continue;

                records.push(record);
            }
        }
    }

    records.sort((a, b) => b.at - a.at);

    const max = Math.max(1, Math.min(LIMITS.maxRecords, Number(limit) || LIMITS.maxRecords));

    return {
        since: start,
        until: end,
        ...summarize(records),
        records: records.slice(0, max),
        truncated: records.length > max
    };
}


/* read() options from a request's ?since=&limit=&run_id=&turn_ids=a,b */
function queryOptions(params) {

    const since = Number(params && params.get("since"));
    const limit = Number(params && params.get("limit"));
    const runId = text(params && params.get("run_id"), 100);
    const turnIds = [...new Set(String((params && params.get("turn_ids")) || "")
        .split(",").map(id => id.trim().slice(0, 100)).filter(Boolean))].slice(0, LIMITS.maxTurnIds);

    return {
        ...(Number.isFinite(since) && since > 0 ? { since } : {}),
        ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
        ...(runId ? { runId } : {}),
        ...(turnIds.length > 0 ? { turnIds } : {})
    };
}


function flush() {

    return AppendQueue.flush();
}


function attach(bus) {

    if (!bus) return false;

    bus.on("request:end", append);

    return true;
}


function detach(bus) {

    if (!bus) return false;

    bus.off("request:end", append);

    return true;
}


module.exports = {
    LIMITS,
    recordOf,
    append,
    read,
    queryOptions,
    summarize,
    ttfbStats,
    listDays,
    flush,
    attach,
    detach
};
