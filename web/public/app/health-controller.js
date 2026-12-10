/*
|--------------------------------------------------------------------------
| Server health (plan U7)
|--------------------------------------------------------------------------
|
| The header's health chip is read from /api/health when the console
| opens, every 30 seconds while the tab is visible, and again after the
| event stream reconnects. Clicking it opens a summary (the gateway, each
| project's state and its last error) instead of the raw JSON.
*/

import { state, touch } from "./store.js";
import { html, mountInModal } from "./dom.js";
import { apiFetch } from "./auth-transport.js";
import { formatBytes } from "./operator-api.js";
import { retryAfterMs } from "./backoff.js";
import { openDialog } from "./dialog.js";

let timer = null;


let started = false;


export async function loadGatewayHealth() {

    try {

        const response = await apiFetch("/api/health");

        if (!response.ok) {
            return;
        }

        state.gatewayHealth = await response.json();
        touch("header", "health");

    } catch {
        /* health is optional */
    }
}


/*
| S2-4 / B4: before the page opens a dropped stream again it asks
| /api/health. A 429 there means the server is rate limiting this client:
| its Retry-After (ms) is returned so the reconnect waits at least that
| long. An answer is stored as the server's health, kept apart from the
| state of this browser's connection (state.reconnecting).
*/
export async function probeServer() {

    try {

        const response = await apiFetch("/api/health");

        if (response.status === 429) {
            return retryAfterMs(response.headers?.get?.("retry-after"));
        }

        if (response.ok) {
            state.gatewayHealth = await response.json();
            touch("header", "health");
        }

    } catch {
        /* the server is unreachable: the backoff alone decides */
    }

    return 0;
}


function HealthSummary() {

    const health = state.gatewayHealth;

    if (!health) {
        return html`<p class="muted">No answer from /api/health yet.</p>`;
    }

    const projects = Object.values(health.projects || {});
    const counts = health.counts || {};
    const gateway = health.gateway || {};

    return html`<div class="health-summary">
        <p class=${`health-overall health-${health.status}`}>${`Server: ${health.status}`}</p>
        <dl class="health-facts">
            ${gateway.active_runs !== undefined ? html`<dt>Active runs</dt><dd>${gateway.active_runs}</dd>` : null}
            ${gateway.memory_bytes ? html`<dt>Memory</dt><dd>${formatBytes(gateway.memory_bytes)}</dd>` : null}
            <dt>Projects</dt><dd>${`${counts.ok || 0} ok · ${counts.degraded || 0} degraded · ${counts.down || 0} down`}</dd>
        </dl>
        ${projects.length ? html`<ul class="health-projects">
            ${projects.map(item => html`<li key=${item.project_id} class=${`health-project health-${item.status}`}>
                <a href=${`/projects/${encodeURIComponent(item.project_id)}?tab=overview`}>${item.project_id}</a>
                <span class="health-project-status">${item.status}</span>
                ${item.last_error ? html`<span class="health-project-error">${String(item.last_error.message || item.last_error)}</span>` : null}
            </li>`)}
        </ul>` : html`<p class="muted">No project has run yet.</p>`}
    </div>`;
}


export function openHealthSummary() {

    let dispose = () => {};

    const handle = openDialog({
        title: "Server health",
        subtitle: "Refreshed every 30 seconds",
        className: "health-modal",
        footer: Modal.button("Refresh", "ghost", () => loadGatewayHealth()),
        onClose: () => dispose()
    });

    dispose = mountInModal(handle, HealthSummary, ["health"]);
    void loadGatewayHealth();

    return handle;
}


/* reads health now and every 30 s while visible; the chip opens the summary */
export function startHealth() {

    /* the first paint (main.js) already asked; a second start keeps that answer */
    if (!started) void loadGatewayHealth();
    started = true;

    clearInterval(timer);
    timer = setInterval(() => {
        if (typeof document === "undefined" || !document.hidden) void loadGatewayHealth();
    }, state.healthPollMs ?? 30000);

    const chip = document.getElementById("gatewayHealth");

    if (chip && !chip.dataset.summary) {
        chip.dataset.summary = "1";
        chip.addEventListener("click", event => {
            /* a project's chip keeps its link to the project's overview */
            if (state.currentProjectId) return;
            event.preventDefault();
            openHealthSummary();
        });
    }
}
