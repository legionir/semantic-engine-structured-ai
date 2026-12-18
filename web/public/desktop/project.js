import { apiFetch } from "../app/auth-transport.js";
import { projectFiles } from "./files.js";
import { projectApi } from "./project-api.js";
import { projectDatabase } from "./project-database.js";
import { projectDocs } from "./project-docs.js";
import { projectDirectory } from "./project-directory.js";
import { projectMemory } from "./project-memory.js";
import { projectTests } from "./project-tests.js";
import { projectSettings } from "./project-settings.js";
import { projectSymbols } from "./project-symbols.js";

const statuses = { idle: "Idle", running: "Running", complete: "Complete", completed: "Complete", done: "Complete", error: "Error", failed: "Failed", paused: "Paused", planned: "Planned", cancelled: "Canceled" };
const activity = new Map([
    ["approval:request", "Approval requested"], ["approval:resolved", "Approval decision recorded"],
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
        .slice(0, 12);
    if (!events.length) {
        add(target, "p", "No recent project activity in this view.");
        return;
    }
    const list = add(target, "ul", "");
    for (const item of events) {
        const date = Number.isSafeInteger(item.at) ? new Date(item.at) : null;
        const time = date && !Number.isNaN(date.valueOf()) ? ` · ${date.toLocaleString()}` : "";
        const outcome = item.type === "approval:resolved" && item.decision === "approved" ? "Approved" :
            item.type === "approval:resolved" && item.decision === "denied" ? "Denied" : null;
        add(list, "li", (outcome ? `Approval decision: ${outcome}` : activity.get(item.type)) + time);
    }
}

function handoff(parent, title, href) {
    const link = add(parent, "a", title);
    link.href = href;
    return link;
}

function section(parent, key, title) {
    const details = add(parent, "details", "");
    details.className = `os-project-directory os-project-${key}`;
    add(details, "summary", title);
    return details;
}

function activityControls(panel, id, signal) {
    const project = encodeURIComponent(id);
    handoff(panel, "Open events in Console", `/projects/${project}?tab=events`);
    const results = add(panel, "div", "Open to load this project's activity.");
    results.setAttribute("role", "status");
    const reload = add(panel, "button", "Refresh activity");
    reload.type = "button";
    let loaded = false;
    let pending = false;
    async function update() {
        if (pending || signal.aborted) return;
        pending = true;
        reload.disabled = true;
        results.textContent = "Loading project activity…";
        try {
            const response = await apiFetch(`/api/projects/${project}/desktop-summary`, {
                credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)])
            });
            if (!response.ok) throw new Error("Unavailable");
            const payload = await response.json();
            if (payload?.schemaVersion !== 1 || payload.project_id !== id) throw new Error("Unknown project");
            if (signal.aborted) return;
            renderActivity(results, payload, id);
            loaded = true;
        } catch {
            if (!signal.aborted) results.textContent = "This project's activity is unavailable.";
        } finally {
            pending = false;
            reload.disabled = false;
        }
    }
    reload.addEventListener("click", update);
    if (panel.tagName === "DETAILS") {
        panel.addEventListener("toggle", () => { if (panel.open && !loaded) update(); });
    } else update();
}

export function projectActivityPane(pane, id) {
    const controller = new AbortController();
    const panel = add(pane, "section", "");
    panel.className = "os-project-directory os-project-activity";
    panel.setAttribute("aria-label", "Project activity");
    activityControls(panel, id, controller.signal);
    return { dispose: () => controller.abort() };
}

export function projectPane(pane, app, pinActivity) {
    const id = app.projectId;
    const project = encodeURIComponent(id);
    const dashboard = (tab = "overview") => `/projects/${project}?tab=${tab}`;
    const consolePath = `/console?project=${project}`;
    const controller = new AbortController();
    const { signal } = controller;
    const workspace = document.createElement("section");
    workspace.className = "os-project-workspace";
    workspace.setAttribute("aria-label", `${app.title} workspace`);
    pane.append(workspace);
    const overview = add(workspace, "header", "");
    add(overview, "h3", "Overview");
    add(overview, "p", "Browse this project here, or open its full tools in Console.");
    handoff(overview, "Open project console", consolePath);
    handoff(overview, "Open overview in Console", dashboard());

    const files = projectFiles(workspace, id);
    const docs = projectDocs(workspace, id);
    const tests = projectTests(workspace, id);
    const api = projectApi(workspace, id);
    const symbols = projectSymbols(workspace, id);
    const database = projectDatabase(workspace, id);
    projectDirectory(workspace, id, dashboard, signal);
    const git = section(workspace, "git", "Git");
    add(git, "p", app.branch ? `Branch at launch: ${app.branch}` : "No branch is available in this view.");
    const changes = handoff(git, "View recorded task changes in Console", `${consolePath}&open=project-changes`);
    changes.target = "_blank";
    changes.rel = "noopener";

    const activityPanel = section(workspace, "activity", "Recent activity");
    const pin = add(activityPanel, "button", "Pin activity shortcut");
    pin.type = "button";
    pin.setAttribute("aria-label", `Pin ${app.title} activity`);
    pin.addEventListener("click", () => pinActivity(pin));
    activityControls(activityPanel, id, signal);
    projectMemory(workspace, id, dashboard("memory"), signal);
    const settings = section(workspace, "settings", "Settings");
    add(settings, "p", "The Console applies your existing project permissions to settings.");
    handoff(settings, "Open project settings in Console", dashboard("settings"));
    projectSettings(settings, id, signal);
    const fileViews = [files, docs, tests, api, symbols, database];
    return { hide() { for (const view of fileViews) view.hide(); },
        dispose() { controller.abort(); for (const view of fileViews) view.dispose(); } };
}
