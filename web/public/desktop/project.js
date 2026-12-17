import { apiFetch } from "../app/auth-transport.js";
import { projectFiles } from "./files.js";
import { projectDirectory } from "./project-directory.js";
import { projectMemory } from "./project-memory.js";

const statuses = { idle: "Idle", running: "Running", complete: "Complete", completed: "Complete", done: "Complete", error: "Error", failed: "Failed", paused: "Paused", planned: "Planned", cancelled: "Canceled" };
const activity = new Map([
    ["run:queued", "Run queued"], ["run:start", "Run started"], ["run:end", "Run ended"],
    ["run:error", "Run stopped with an error"], ["queue:changed", "Queue changed"],
    ["plan:step_synced", "Plan updated"], ["delegation:start", "Delegation started"],
    ["delegation:end", "Delegation ended"], ["context:memory", "Memory loaded"]
]);

function add(parent, tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
}

function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value : 0; }

function renderActivity(target, payload, projectId) {
    target.replaceChildren();
    const status = Object.hasOwn(statuses, payload.status) ? statuses[payload.status] : "Unknown";
    const queued = count(payload.queue_length);
    add(target, "p", `${status} · ${queued} queued · ${count(payload.active_count)} active · ${count(payload.approval_count)} approvals`);
    const events = (Array.isArray(payload.events) ? payload.events : [])
        .filter(item => item && item.project_id === projectId && activity.has(item.type))
        .slice(0, 5);
    if (!events.length) {
        add(target, "p", "No recent project activity in this view.");
        return;
    }
    const list = add(target, "ul", "");
    for (const item of events) {
        const date = Number.isSafeInteger(item.at) ? new Date(item.at) : null;
        const time = date && !Number.isNaN(date.valueOf()) ? ` · ${date.toLocaleString()}` : "";
        add(list, "li", activity.get(item.type) + time);
    }
}

export function projectPane(pane, app) {
    const id = app.projectId;
    add(pane, "p", "Open this project in the console for files, tasks, terminal, and settings.");
    const link = add(pane, "a", "Open project console");
    link.href = `/console?project=${encodeURIComponent(id)}`;
    if (app.branch) add(pane, "p", `Branch: ${app.branch}`);
    const activityPanel = document.createElement("details");
    activityPanel.className = "os-project-activity";
    pane.append(activityPanel);
    add(activityPanel, "summary", "Recent activity");
    const results = add(activityPanel, "div", "Open to load this project's activity.");
    results.setAttribute("role", "status");
    const reload = add(activityPanel, "button", "Refresh activity");
    reload.type = "button";
    let loaded = false;
    let pending = false;
    async function update() {
        if (pending) return;
        pending = true;
        reload.disabled = true;
        results.textContent = "Loading project activity…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(id)}/desktop-summary`, {
                credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8_000)
            });
            if (!response.ok) throw new Error("Unavailable");
            const payload = await response.json();
            if (payload?.schemaVersion !== 1 || payload.project_id !== id) throw new Error("Unknown project");
            renderActivity(results, payload, id);
            loaded = true;
        } catch {
            results.textContent = "This project's activity is unavailable.";
        } finally {
            pending = false;
            reload.disabled = false;
        }
    }
    activityPanel.addEventListener("toggle", () => { if (activityPanel.open && !loaded) update(); });
    reload.addEventListener("click", update);
    const files = projectFiles(pane, id);
    projectDirectory(pane, id);
    projectMemory(pane, id);
    return files;
}
