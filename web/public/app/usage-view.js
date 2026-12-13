/*
|--------------------------------------------------------------------------
| Token usage (More → Usage)
|--------------------------------------------------------------------------
|
| What the model requests of the project on screen used, from the usage
| log the server keeps (one line per request: agent, model, input, output
| and cached tokens, estimated or reported, duration). The totals of a
| range (today, 7, 30 or 90 days), then one table at a time: by model, by
| agent, by day, or the requests themselves; and a CSV of the requests.
| Tokens only: the console never shows a price.
*/

import { state, touch } from "./store.js";
import { html, mountInModal } from "./dom.js";
import { apiRequest } from "./operator-api.js";
import { formatTokens, plural, sectionLine, tokensText } from "./formatters.js";
import { SkeletonCards, SkeletonRows } from "./skeleton-view.js";
import { usageCsv } from "./usage-csv.mjs";


export const RANGES = Object.freeze([
    { id: "today", label: "Today" },
    { id: "7", label: "7 days" },
    { id: "30", label: "30 days" },
    { id: "90", label: "90 days" },
    { id: "conversation", label: "This conversation" }
]);

export const VIEWS = Object.freeze([
    { id: "model", label: "By model" },
    { id: "agent", label: "By agent" },
    { id: "day", label: "By day" },
    { id: "requests", label: "Requests" }
]);

let usageHandle = null;
let usageRequest = 0;

const LIMITS = Object.freeze({ shownRequests: 200, dayMs: 24 * 60 * 60 * 1000, turnIds: 200, conversationDays: 90 });


function usage() {

    if (!state.usage) state.usage = { range: "7", view: "model", data: null, error: null, loading: false, projectId: null, runId: null };

    return state.usage;
}


/* the usage of the conversation on screen: a project's, or the default workspace's */
export function usageUrl(projectId, since, runId = null, turnIds = null) {

    const base = projectId
        ? `/api/projects/${encodeURIComponent(projectId)}/usage?since=${since}`
        : `/api/usage?since=${since}`;
    const turns = Array.isArray(turnIds) ? `&turn_ids=${turnIds.map(encodeURIComponent).join(",")}` : "";

    return `${runId ? `${base}&run_id=${encodeURIComponent(runId)}` : base}${turns}`;
}


/* M5-5: the turns of the conversation on screen, newest last, and when it began */
export function conversationTurns(messages) {

    const ids = [];
    let first = null;

    for (const message of messages || []) {
        if (Number.isFinite(message?.at)) first = first === null ? message.at : Math.min(first, message.at);
        if (message?.turn_id && !ids.includes(message.turn_id)) ids.push(message.turn_id);
    }

    return { turnIds: ids.slice(-LIMITS.turnIds), since: first };
}


/* where a range starts: local midnight for Today, the conversation's first message, else N days back */
export function rangeStart(range, now = Date.now(), conversationSince = null) {

    if (range === "conversation") {
        return Number.isFinite(conversationSince) ? Math.max(0, conversationSince - 60 * 1000) : now - LIMITS.conversationDays * LIMITS.dayMs;
    }

    if (range === "today") {
        const midnight = new Date(now);
        midnight.setHours(0, 0, 0, 0);
        return midnight.getTime();
    }

    return now - Number(range) * LIMITS.dayMs;
}


function when(at) {

    return new Date(at).toLocaleString("en-GB", { hour12: false, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}


function Meter({ label, value, detail }) {

    return html`<div class="system-meter">
        <span class="label">${label}</span>
        <span class="value">${value}</span>
        ${detail ? html`<span class="muted">${detail}</span>` : null}
    </div>`;
}


/* a request that never answered: cancelled (the user stopped it) or its failure */
function outcomeNote(record) {

    const cancelled = record.cancelled === true || (record.failed && record.outcome === "aborted");

    if (cancelled) return html` <span class="muted usage-cancelled" title="stopped before it answered">· cancelled</span>`;

    return record.failed ? html` <span class="muted" title=${record.outcome || "failed"}>· ${record.outcome || "failed"}</span>` : null;
}


function GroupTable({ rows, name, heading }) {

    if (!rows.length) return html`<p class="empty">No model request in this range.</p>`;

    return html`<div class="table-scroll">
        <table class="usage-table">
            <thead><tr><th>${heading}</th><th class="num">requests</th><th class="num">input</th><th class="num">output</th><th class="num">cached</th><th class="num">TTFB median</th></tr></thead>
            <tbody>
                ${rows.map(row => html`<tr key=${row[name]}>
                    <td class="name" title=${row[name]}>${row[name]}${row.estimated > 0 ? html` <span class="muted" title="the endpoint sent no usage for these; their tokens are estimated">· ~${row.estimated}</span>` : null}</td>
                    <td class="num">${row.requests}</td>
                    <td class="num" title=${row.prompt_tokens.toLocaleString("en-US")}>${formatTokens(row.prompt_tokens)}</td>
                    <td class="num" title=${row.completion_tokens.toLocaleString("en-US")}>${formatTokens(row.completion_tokens)}</td>
                    <td class="num">${row.cached_tokens ? formatTokens(row.cached_tokens) : "–"}</td>
                    <td class="num">${row.ttfb_median_ms ? `${(row.ttfb_median_ms / 1000).toFixed(1)} s` : "–"}</td>
                </tr>`)}
            </tbody>
        </table>
    </div>`;
}


function RequestTable({ records, truncated, scanTruncated }) {

    if (!records.length) return html`<p class="empty">No model request in this range.</p>`;

    const shown = records.slice(0, LIMITS.shownRequests);

    return html`<div class="table-scroll">
        <table class="usage-table">
            <thead><tr><th>time</th><th>agent</th><th>model</th><th class="num">input</th><th class="num">output</th><th class="num">cached</th><th class="num">ttfb</th><th class="num">took</th></tr></thead>
            <tbody>
                ${shown.map((record, index) => html`<tr key=${`${record.at}-${index}`} class=${record.estimated ? "estimated" : ""}>
                    <td class="when">${when(record.at)}</td>
                    <td class="name" title=${record.scope || record.agent}>${record.agent}${record.run_id ? null : html` <span class="muted">· outside a task</span>`}${outcomeNote(record)}</td>
                    <td class="name" title=${record.model || ""}>${record.model || "–"}</td>
                    <td class="num" title=${record.sections
                        ? `${record.prompt_tokens.toLocaleString("en-US")} input ≈ ${sectionLine(record.sections)}`
                        : record.estimated ? "estimated: the endpoint sent no usage" : record.prompt_tokens.toLocaleString("en-US")}>${record.estimated ? "~" : ""}${formatTokens(record.prompt_tokens)}</td>
                    <td class="num">${record.estimated ? "~" : ""}${formatTokens(record.completion_tokens)}</td>
                    <td class="num">${record.cached_tokens ? formatTokens(record.cached_tokens) : "–"}</td>
                    <td class="num" title="time to the first streamed chunk">${record.ttfb_ms ? `${(record.ttfb_ms / 1000).toFixed(1)} s` : "–"}</td>
                    <td class="num">${record.duration_ms ? `${(record.duration_ms / 1000).toFixed(1)} s` : ""}</td>
                </tr>`)}
            </tbody>
        </table>
        ${records.length > shown.length || truncated
            ? html`<p class="muted usage-more">${`Showing ${shown.length}; Export CSV has ${records.length} matching records ${scanTruncated ? "from the scanned subset" : truncated ? "from the result limit" : "in this range"}.`}</p>`
            : null}
    </div>`;
}


export function UsageBody({ view, actions }) {

    const data = currentUsage(view) ? view.data : null;

    const toolbar = html`<div class="usage-toolbar">
        <div class="segmented usage-range" role="radiogroup" aria-label="Range">
            ${RANGES.map(range => html`<button type="button" class="segment" role="radio" key=${range.id}
                aria-checked=${String(view.range === range.id)} onClick=${() => actions.range(range.id)}>${range.label}</button>`)}
        </div>
        ${state.currentRunId ? html`<button type="button" class="ghost usage-this-run" title="Only the model requests of the run on screen" aria-pressed=${String(Boolean(view.runId))} onClick=${() => actions.thisRun()}>${view.runId ? "All runs" : "This run"}</button>` : null}
        <button type="button" class="ghost usage-refresh" title="Read the usage log again" disabled=${view.loading} onClick=${() => actions.refresh()}>${view.loading ? "Loading…" : "Refresh"}</button>
        <button type="button" class="ghost usage-export" title="Download the requests of this range as a CSV file" disabled=${!data || data.records.length === 0} onClick=${() => actions.exportCsv()}>Export CSV</button>
    </div>`;

    if (view.error && !data && currentUsage(view)) return html`<div class="usage-view">${toolbar}<p class="mcp-error">${view.error}</p></div>`;

    if (!data) {
        return html`<div class="usage-view">${toolbar}
            <${SkeletonCards} count=${4} label="Loading…" />
            <${SkeletonRows} count=${4} compact=${true} label="Loading usage…" />
        </div>`;
    }

    const totals = data.totals;
    const ttfbDetail = totals.ttfb_avg_ms !== null && totals.ttfb_avg_ms !== undefined
        ? `first byte ${totals.ttfb_avg_ms} ms avg${totals.ttfb_median_ms ? ` · median ${totals.ttfb_median_ms} ms` : ""}${totals.ttfb_max_ms ? ` · max ${totals.ttfb_max_ms} ms` : ""}`
        : null;
    const views = {
        model: () => html`<${GroupTable} rows=${data.by_model} name="model" heading="model" />`,
        agent: () => html`<${GroupTable} rows=${data.by_agent} name="agent" heading="agent" />`,
        day: () => html`<${GroupTable} rows=${data.by_day} name="day" heading="day (UTC)" />`,
        requests: () => html`<${RequestTable} records=${data.records} truncated=${data.truncated} scanTruncated=${data.scan_truncated} />`
    };

    return html`<div class="usage-view">
        ${toolbar}
        ${data.scan_truncated ? html`<p class="mcp-error" role="status">The server did not scan the full range. Totals, tables, and CSV cover only the scanned subset.</p>` : null}
        <div class="system-meters usage-meters">
            <${Meter} label="Requests" value=${String(totals.requests)} detail=${[
                totals.failed ? `${totals.failed} failed (429/timeout)` : null,
                totals.cancelled ? `${totals.cancelled} cancelled` : null,
                totals.estimated ? `${totals.estimated} estimated` : "all reported by the endpoint",
                ttfbDetail
            ].filter(Boolean).join(" · ")} />
            <${Meter} label="Input" value=${formatTokens(totals.prompt_tokens)} detail=${totals.cached_tokens ? `${formatTokens(totals.cached_tokens)} cached` : `${totals.prompt_tokens.toLocaleString("en-US")} tokens`} />
            <${Meter} label="Output" value=${formatTokens(totals.completion_tokens)} detail=${`${totals.completion_tokens.toLocaleString("en-US")} tokens`} />
            <${Meter} label="Per request" value=${totals.requests ? tokensText({ prompt_tokens: totals.prompt_tokens / totals.requests, completion_tokens: totals.completion_tokens / totals.requests }) : "–"} detail="average per request" />
        </div>
        <div class="segmented usage-views" role="radiogroup" aria-label="Show">
            ${VIEWS.map(item => html`<button type="button" class="segment" role="radio" key=${item.id}
                aria-checked=${String(view.view === item.id)} onClick=${() => actions.show(item.id)}>${item.label}</button>`)}
        </div>
        ${views[view.view] ? views[view.view]() : views.model()}
        <p class="muted usage-note">${`~ marks tokens estimated where the endpoint sent no usage. Discussions, reviews and direct chats count too. Kept ${data.retention_days > 0 ? plural(data.retention_days, "day") : "forever"} (USAGE_RETENTION_DAYS).${view.error ? ` · ${view.error}` : ""}`}</p>
    </div>`;
}


function selectionKey(view) {
    const conversation = view.range === "conversation" ? conversationTurns(state.messages) : null;
    return JSON.stringify([state.projectNavigation, state.currentProjectId, view.range, view.runId, view.runId ? state.currentRunId : null,
        conversation ? state.session?.id || null : null, conversation?.turnIds || null]);
}

function currentUsage(view) {
    return view.selectionKey === selectionKey(view);
}

async function refresh() {

    const view = usage();
    const handle = usageHandle;
    const request = ++usageRequest;
    if (view.runId !== state.currentRunId) view.runId = null;
    const key = selectionKey(view);
    const projectId = state.currentProjectId || null;
    const conversation = view.range === "conversation" ? conversationTurns(state.messages) : null;
    const turnIds = conversation ? (conversation.turnIds.length ? conversation.turnIds : ["none"]) : null;
    const url = usageUrl(projectId, rangeStart(view.range, Date.now(), conversation?.since), view.runId, turnIds);
    view.projectId = projectId;
    view.selectionKey = key;
    view.loading = true;
    view.data = null;
    view.error = null;
    touch("usage");

    const result = await apiRequest(url);
    if (handle !== usageHandle || request !== usageRequest) return;
    if (!currentUsage(view)) {
        view.loading = false;
        touch("usage");
        return;
    }

    view.loading = false;
    if (result.ok && result.payload && result.payload.totals && Array.isArray(result.payload.records)) {
        view.data = result.payload;
    } else {
        view.error = result.ok ? "The server sent no usage (is it up to date?)" : result.error;
    }
    touch("usage");
}

const actions = {

    range(id) {
        const view = usage();
        if (view.range === id) return;
        view.range = id;
        void refresh();
    },

    /* RT-10/R38: "this run" — only the requests of the last run on screen */
    thisRun() {
        const view = usage();
        const runId = state.currentRunId || null;
        if (!runId) return;
        view.runId = view.runId === runId ? null : runId;
        void refresh();
    },

    show(id) {
        usage().view = id;
        touch("usage");
    },

    refresh() {
        void refresh();
    },

    exportCsv() {
        const view = usage();
        if (!view.data || view.loading || !currentUsage(view)) return;
        const blob = new Blob([usageCsv(view.data.records)], { type: "text/csv" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `token-usage-${view.projectId || "default"}-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
};


export function openUsage() {

    if (usageHandle?.isOpen()) return usageHandle;
    let dispose = () => {};
    const view = usage();
    const project = state.currentProjectId ? (state.projects || []).find(entry => entry.id === state.currentProjectId) : null;

    view.data = null;
    view.error = null;
    view.runId = null;

    const handle = Modal.open({
        title: "Usage",
        subtitle: `Tokens of each model request · ${project ? project.name || project.id : state.currentProjectId || "default workspace"}`,
        size: "large",
        className: "usage-modal",
        onClose: () => { usageHandle = null; usageRequest++; dispose(); }
    });

    usageHandle = handle;
    dispose = mountInModal(handle, () => UsageBody({ view: usage(), actions }), ["usage", "projects", "chat", "run"]);

    void refresh();

    return handle;
}
