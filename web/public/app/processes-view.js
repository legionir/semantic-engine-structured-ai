/*
|--------------------------------------------------------------------------
| Processes view
|--------------------------------------------------------------------------
|
| The programs the agent started in the background (process_start): a
| list, running ones first, then the latest finished; and, for the chosen
| one, a head (its command, state and Ctrl+C / Kill) and an input line.
| Its output is an xterm.js screen the controller owns outside this tree,
| between the head and the input line, so a redraw never touches it.
| On a phone the list and the chosen process take turns (← Processes).
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { SkeletonRows } from "./skeleton-view.js";


export function createProcessesState() {

    return {
        list: null,
        error: null,
        activeId: null,
        connection: "idle",
        pending: new Set(),
        draft: ""
    };
}


export function elapsed(ms) {

    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));

    if (seconds < 60) return `${seconds} s`;

    const minutes = Math.floor(seconds / 60);

    if (minutes < 60) return `${minutes} min`;

    const hours = Math.floor(minutes / 60);

    return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}


/* "running 3 min", "exited 0", "killed (SIGKILL)", "failed" */
export function stateText(item, now = Date.now()) {

    if (item.status === "running") return `running ${elapsed(now - (item.started_at || now))}`;
    if (item.status === "failed") return "failed to start";
    if (item.signal) return `killed (${item.signal})`;

    return `exited ${item.exit_code ?? "?"}`;
}


function tone(item) {

    if (item.status === "running") return "running";

    return item.status === "failed" || item.signal || (item.exit_code ?? 0) !== 0 ? "failed" : "done";
}


function Row({ item, active, onSelect }) {

    return html`<li key=${item.id}>
        <button
            type="button"
            class=${`process-row ${tone(item)}${active ? " active" : ""}`}
            aria-current=${active ? "true" : null}
            data-process-id=${item.id}
            onClick=${() => onSelect(item.id)}
        >
            <span class="process-dot" aria-hidden="true"></span>
            <span class="process-command">${item.command}</span>
            <span class="process-meta muted">${[
                item.id,
                item.pid ? `pid ${item.pid}` : null,
                item.project_id || null,
                stateText(item)
            ].filter(Boolean).join(" · ")}</span>
        </button>
    </li>`;
}


export function ProcessList({ view, actions }) {

    if (view.error && !view.list) return html`<p class="mcp-error" role="alert">${view.error}</p>`;
    if (!view.list) return html`<${SkeletonRows} count=${3} compact=${true} label="Loading processes…" />`;

    const running = view.list.filter(item => item.status === "running");
    const finished = view.list.filter(item => item.status !== "running");
    const rows = items => html`<ul class="process-rows">${items.map(item => html`<${Row}
        item=${item} active=${item.id === view.activeId} onSelect=${actions.select} />`)}</ul>`;

    return html`
        ${view.error ? html`<p class="mcp-error" role="alert">${view.error}</p>` : null}
        <h3 class="process-group">${`Running (${running.length})`}</h3>
        ${running.length > 0 ? rows(running) : html`<p class="empty">No process is running. The agent's background programs (a dev server, a watcher…) appear here.</p>`}
        ${finished.length > 0 ? html`<h3 class="process-group">${`Finished (${finished.length})`}</h3>${rows(finished)}` : null}
    `;
}


export function ProcessHead({ view, actions }) {

    const item = view.list?.find(entry => entry.id === view.activeId);

    if (!item) return html`<p class="empty process-none">Choose a process to see its output.</p>`;

    const running = item.status === "running";
    const busy = view.pending.has(item.id);

    return html`<div class="process-head">
        <button type="button" class="ghost process-back" aria-label="Back to the processes" onClick=${() => actions.select(null)}>← Processes</button>
        <div class="process-title">
            <code class="process-command" title=${item.command}>${item.command}</code>
            <span class="process-meta muted">
                <span class=${`process-state ${tone(item)}`}>${stateText(item)}</span>
                ${[item.pid ? `pid ${item.pid}` : null, item.interactive ? "PTY" : "pipes", item.cwd, item.dropped_chunks ? "older output dropped" : null]
                    .filter(Boolean).map(part => html`<span>${part}</span>`)}
                <span class=${`terminal-connection ${view.connection}`}>${view.connection}</span>
            </span>
        </div>
        <div class="process-actions">
            <button type="button" class="ghost process-interrupt" disabled=${!running || busy}
                title="Send Ctrl+C (SIGINT)" onClick=${() => actions.interrupt(item.id)}>Ctrl+C</button>
            <button type="button" class="ghost danger process-kill" disabled=${!running || busy}
                title="Stop it: SIGTERM, then SIGKILL if it is still running" onClick=${() => actions.kill(item)}>${busy ? "Stopping…" : "Kill"}</button>
        </div>
    </div>`;
}


export function ProcessInput({ view, actions }) {

    const item = view.list?.find(entry => entry.id === view.activeId);

    if (!item || item.status !== "running") return null;

    if (!item.accepts_input) return html`<p class="muted process-input-closed">This process no longer reads input.</p>`;

    return html`<form class="process-input" onSubmit=${event => {
        event.preventDefault();
        actions.send(item.id);
    }}>
        <input
            type="text"
            class="process-input-field"
            autocomplete="off"
            spellcheck=${false}
            aria-label="Input for the process"
            placeholder=${item.interactive ? "Type a line, or type straight into the output" : "Type a line; Enter sends it"}
            value=${view.draft}
            onInput=${event => actions.draft(event.currentTarget.value)}
        />
        <button type="submit" class="process-send">Send</button>
    </form>`;
}
