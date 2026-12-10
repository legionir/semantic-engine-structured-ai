/*
|--------------------------------------------------------------------------
| Logs view
|--------------------------------------------------------------------------
|
| The application log: failed AI requests (status, endpoint, model and the
| response body), retries, run / tool / hook / MCP failures, server errors
| and crashes (M5-4). Summary counts head the page (each one a shortcut
| to its level); chips choose the minimum level and the source; a search
| reads messages and details. Each row is two lines — time, level, source
| and facts, then the message — and expands to its details. A Clear
| waiting on its Undo hides what it will clear. Drawn from state.logs only.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { WindowedList } from "../ui/list-window.js";
import { formatStamp } from "./operator-api.js";
import { SkeletonRows } from "./skeleton-view.js";


const RANK = { debug: 0, info: 1, warn: 2, error: 3 };


export function createLogsState() {

    return {
        entries: [],
        summary: null,
        level: "info",
        source: "",
        text: "",
        expanded: new Set(),
        live: false,
        loading: false,
        error: null,
        unseenErrors: 0,
        seenId: 0,
        badgePrimed: false,
        follow: true,
        /* M5-4: entries up to this id are hidden while a Clear waits on Undo */
        clearedThrough: 0,
        undoMs: 6000
    };
}


/* the entries the current filters show, newest first */
export function visibleEntries(logs) {

    const minimum = RANK[logs.level] ?? 0;
    const text = logs.text.trim().toLowerCase();

    return logs.entries
        .filter(entry =>
            entry.id > (logs.clearedThrough || 0) &&
            (RANK[entry.level] ?? 0) >= minimum &&
            (!logs.source || entry.source === logs.source) &&
            (!text || JSON.stringify(entry).toLowerCase().includes(text)))
        .slice()
        .reverse();
}


export function logsSubtitle(logs) {

    const counts = logs.summary?.counts;

    if (!counts) return logs.live ? "live" : "";

    return `${counts.error} error(s) · ${counts.warn} warning(s) · ${logs.summary.total} entr${logs.summary.total === 1 ? "y" : "ies"}${logs.live ? " · live" : ""}`;
}


function detailText(details) {

    try {
        return JSON.stringify(details, null, 2);
    } catch {
        return String(details);
    }
}


function aiFacts(entry) {

    const details = entry.details || {};
    const facts = [];

    if (details.status) facts.push(`HTTP ${details.status}`);
    if (details.model) facts.push(details.model);
    if (details.provider) facts.push(details.provider);
    if (details.attempt) facts.push(`attempt ${details.attempt}`);
    if (details.duration_ms !== undefined) facts.push(`${details.duration_ms} ms`);

    return facts.join(" · ");
}


function LogRow({ entry, open, actions }) {

    const facts = aiFacts(entry);
    const hasDetails = entry.details && Object.keys(entry.details).length > 0;

    return html`<li class=${`log-entry level-${entry.level}${open ? " open" : ""}`}>
        <button type="button" class="log-entry-head" aria-expanded=${open} onClick=${() => actions.toggle(entry.id)}>
            <span class="log-entry-meta">
                <span class="log-time">${formatStamp(entry.at)}</span>
                <span class=${`log-level level-${entry.level}`}>${entry.level}</span>
                <span class="log-source">${entry.source}</span>
                ${facts ? html`<span class="log-facts">${facts}</span>` : null}
            </span>
            <span class="log-message">${entry.message}</span>
        </button>
        ${open ? html`<div class="log-entry-body">
            ${entry.details?.response ? html`<div class="log-response">
                <div class="log-label">Response body</div>
                <pre>${entry.details.response}</pre>
            </div>` : null}
            ${hasDetails ? html`<pre class="log-details">${detailText(entry.details)}</pre>` : html`<p class="muted">No details.</p>`}
            ${entry.run_id ? html`<p class="muted">run ${entry.run_id}</p>` : null}
            <button type="button" class="ghost" onClick=${() => actions.copy(entry)}>Copy entry</button>
        </div>` : null}
    </li>`;
}


const LEVEL_CHIPS = Object.freeze([
    { value: "debug", label: "All" },
    { value: "info", label: "Info+" },
    { value: "warn", label: "Warn+" },
    { value: "error", label: "Errors" }
]);


/* a row of chips that picks one value: a radio group */
function ChipGroup({ label, className, options, value, onPick }) {

    return html`<div class=${`logs-chips ${className}`} role="radiogroup" aria-label=${label}>
        ${options.map(option => html`<button
            type="button"
            role="radio"
            key=${option.value}
            class=${`chip logs-chip${option.value === value ? " active" : ""}`}
            aria-checked=${option.value === value ? "true" : "false"}
            data-value=${option.value}
            onClick=${() => onPick(option.value)}
        >${option.label}</button>`)}
    </div>`;
}


/* the counts of the whole log; a count is a shortcut to its level */
function Summary({ logs, actions }) {

    const counts = logs.summary?.counts;

    if (!counts) return null;

    const cleared = (logs.clearedThrough || 0) > 0;
    const items = [
        { level: "error", label: "Errors", count: cleared ? 0 : counts.error || 0 },
        { level: "warn", label: "Warnings", count: cleared ? 0 : counts.warn || 0 },
        { level: "info", label: "Info", count: cleared ? 0 : counts.info || 0 },
        { level: "debug", label: "Total", count: cleared ? 0 : logs.summary.total || 0 }
    ];

    return html`<div class="logs-summary" role="group" aria-label="Log summary">
        ${items.map(item => html`<button type="button" key=${item.level}
            class=${`logs-count level-${item.level}${logs.level === item.level ? " active" : ""}`}
            data-level=${item.level} aria-pressed=${logs.level === item.level ? "true" : "false"}
            onClick=${() => actions.level(item.level)}>
            <span class="logs-count-value">${item.count}</span>
            <span class="logs-count-label">${item.label}</span>
        </button>`)}
    </div>`;
}


export function LogsBody({ logs, actions }) {

    const sources = logs.summary?.sources || [];
    const entries = visibleEntries(logs);

    return html`<div class="logs-workspace">
        <${Summary} logs=${logs} actions=${actions} />
        <div class="logs-toolbar">
            <${ChipGroup} label="Minimum level" className="logs-levels" options=${LEVEL_CHIPS}
                value=${logs.level} onPick=${actions.level} />
            ${sources.length > 0 ? html`<${ChipGroup} label="Source" className="logs-sources"
                options=${[{ value: "", label: "All sources" }, ...sources.map(source => ({ value: source, label: source }))]}
                value=${logs.source} onPick=${actions.source} />` : null}
            <input
                type="search"
                class="logs-search"
                placeholder="Search messages and details"
                aria-label="Search the log"
                value=${logs.text}
                onInput=${event => actions.text(event.currentTarget.value)}
            />
        </div>
        ${logs.error ? html`<p class="logs-error" role="alert">${logs.error}</p>` : null}
        ${logs.loading && entries.length === 0
            ? html`<${SkeletonRows} count=${6} label="Loading…" />`
            : entries.length === 0
                ? html`<p class="empty">No log entries match these filters.</p>`
                : html`<${WindowedList}
                    listClass="log-list"
                    items=${entries}
                    disabled=${logs.expanded.size > 0}
                    renderRow=${entry => html`<${LogRow} key=${entry.id} entry=${entry} open=${logs.expanded.has(entry.id)} actions=${actions} />`}
                />`}
        ${logs.summary?.file ? html`<p class="muted logs-file">Log file: ${logs.summary.file}</p>` : null}
    </div>`;
}
