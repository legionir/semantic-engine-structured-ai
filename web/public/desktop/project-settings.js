import { apiFetch } from "../app/auth-transport.js";

const labels = new Map([
    ["default", "System default"], ["environment", "Global environment"], ["override", "Global Console override"],
    ["project", "Project"], ["session", "Session"]
]);
const settingLabels = new Map([
    ["AGENT_TEMPERATURE", "Model temperature"], ["AGENT_VERBOSE", "Verbose output"],
    ["KEEP_RECENT_EXCHANGES", "Recent exchanges kept"], ["MAX_ITERATIONS", "Max iterations"],
    ["MAX_PARALLEL_TOOLS", "Max parallel tools"]
]);

function add(parent, tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
}

export function projectSettings(panel, id, signal) {
    add(panel, "h4", "Effective project tuning");
    add(panel, "p", "Read-only. In order of priority: Session, Project, Global, then System defaults.");
    const status = add(panel, "p", "Open to load this project's configuration.");
    status.setAttribute("role", "status");
    const list = add(panel, "ul", "");
    list.className = "os-project-setting-values";
    const refresh = add(panel, "button", "Refresh project tuning");
    refresh.type = "button";
    refresh.hidden = true;
    async function load() {
        if (!panel.open || refresh.disabled || signal.aborted) return;
        refresh.disabled = true;
        list.replaceChildren();
        status.textContent = "Loading effective project tuning…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(id)}/configuration-summary`, {
                credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
            });
            if (signal.aborted) return;
            if (response.status === 403) {
                status.textContent = "Project tuning requires an admin console session.";
                refresh.hidden = true;
                return;
            }
            if (!response.ok) throw new Error("Project tuning unavailable");
            const view = await response.json();
            if (view.schemaVersion !== 1 || view.project_id !== id || !Array.isArray(view.settings)) throw new Error("Wrong project tuning snapshot");
            if (signal.aborted) return;
            const seen = new Set();
            for (const row of view.settings.slice(0, settingLabels.size)) {
                const name = settingLabels.get(row?.key);
                if (!name || seen.has(row.key)) continue;
                const value = row.invalid === true ? "Invalid value" :
                    typeof row.value === "boolean" ? (row.value ? "On" : "Off") : Number.isFinite(row.value) ? String(row.value) : null;
                if (!value) continue;
                seen.add(row.key);
                const source = labels.get(row.source);
                const line = add(list, "li", `${name}: ${value}${source ? ` (${source})` : ""}`);
                line.title = row.key;
            }
            status.textContent = seen.size ? "Loaded for this project. For Global diagnostics, open System." : "No settings are available for this project.";
            refresh.hidden = false;
        } catch {
            if (!signal.aborted) {
                status.textContent = "Project tuning is unavailable.";
                refresh.hidden = false;
            }
        } finally {
            refresh.disabled = false;
        }
    }
    panel.addEventListener("toggle", load);
    refresh.addEventListener("click", load);
}
