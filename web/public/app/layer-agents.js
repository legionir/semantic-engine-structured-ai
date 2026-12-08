/*
|--------------------------------------------------------------------------
| Which agents run on each layer (G6-2)
|--------------------------------------------------------------------------
|
| Under each layer model in LLM settings: the agents that run on it, read
| from GET /api/agents (each internal, project and persona entry carries
| the layer it resolves at), or a warning when none is mapped there. The
| runtime also picks a layer by delegation depth (a spawned agent at L1,
| its child at L2, deeper at L3) and SUMMARY for the summariser; the line
| says so, so an empty layer is not mistaken for an unused one.
|--------------------------------------------------------------------------
*/

import { state, touch } from "./store.js";
import { html } from "./dom.js";
import { apiFetch } from "./auth-transport.js";


const ALSO = Object.freeze({
    MAIN: "",
    L1: "Also any agent delegated one level deep.",
    L2: "Also any agent delegated two levels deep.",
    L3: "Also any agent delegated three or more levels deep.",
    SUMMARY: "The summariser condenses long conversations on this layer."
});


/* role → [{ name, kind }] from the /api/agents payload */
export function agentsByLayer(data) {

    const map = { MAIN: [], L1: [], L2: [], L3: [], SUMMARY: [] };

    const add = (entries, kind) => {
        for (const entry of entries || []) {
            const layer = String(entry.layer || entry.model_role || "").toUpperCase();
            if (map[layer]) map[layer].push({ name: entry.name || entry.id, kind });
        }
    };

    add(data?.internal, "internal");
    add(data?.project, "project");
    add(data?.personas, "persona");

    return map;
}


export async function loadLayerAgents() {

    state.layerAgents = { ...(state.layerAgents || {}), loading: true };
    touch("settings");

    try {
        const response = await apiFetch("/api/agents");
        const payload = await response.json().catch(() => ({}));
        state.layerAgents = response.ok
            ? { map: agentsByLayer(payload), error: null, loading: false }
            : { map: null, error: payload.error || `HTTP ${response.status}`, loading: false };
    } catch (error) {
        state.layerAgents = { map: null, error: error.message || "agents unavailable", loading: false };
    }

    touch("settings");
}


export function LayerAgents({ role, view }) {

    if (!view || view.loading || !view.map) return null;

    const agents = view.map[role] || [];
    const shown = agents.slice(0, 6);
    const more = agents.length - shown.length;
    const note = ALSO[role] || "";

    if (agents.length === 0) {
        return html`<div class="layer-agents is-empty" data-role=${role} role="note">
            <span class="badge warn">No agent mapped</span>
            <span class="muted">${note || "No agent runs on this layer."}</span>
        </div>`;
    }

    return html`<div class="layer-agents" data-role=${role}>
        <span class="layer-agents-label muted">Runs</span>
        ${shown.map(agent => html`<span key=${`${agent.kind}:${agent.name}`} class=${`chip layer-agent kind-${agent.kind}`} title=${agent.kind}>${agent.name}</span>`)}
        ${more > 0 ? html`<span class="muted">+${more} more</span>` : null}
        ${note ? html`<span class="muted layer-agents-note">${note}</span>` : null}
    </div>`;
}
