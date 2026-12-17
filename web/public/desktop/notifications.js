import { apiFetch } from "../app/auth-transport.js";
import { packageHistory } from "./package-history.js";
import { consoleHealth } from "./system.js";
import { validationPane } from "./validation.js";

const groupingKey = "structured-ai:notification-grouping:v1";

const labels = new Map([
    ["approval:request", "Approval requested"], ["approval:resolved", "Approval resolved"],
    ["run:error", "Run stopped with an error"], ["run:end", "Run finished"],
    ["plan:step_synced", "Plan updated"]
]);

function add(parent, tag, value) {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    parent.append(node);
    return node;
}

function rowsFor(data, id) {
    const seen = new Set();
    const events = Array.isArray(data.events) ? data.events.slice(0, 20) : [];
    return events.filter(item => {
        if (item?.project_id !== id || !labels.has(item.type) || item.source !== "console-project" ||
            !Number.isSafeInteger(item.ordinal) || item.ordinal < 0 || !Number.isSafeInteger(item.at) ||
            item.at < 0 || !Number.isFinite(+new Date(item.at)) || seen.has(item.ordinal)) return false;
        seen.add(item.ordinal);
        return true;
    }).sort((left, right) => right.at - left.at || left.ordinal - right.ordinal);
}

function time(parent, at) {
    const date = new Date(at);
    const value = add(parent, "time", date.toLocaleString());
    value.dateTime = date.toISOString();
}

function quickSettings(parent, regroup) {
    const details = add(parent, "details");
    details.className = "os-notice-settings";
    add(details, "summary", "Quick settings");
    add(details, "p", "These settings only change the browser appearance and this tab's notification display.");
    const theme = globalThis.StructuredAiTheme;
    let syncTheme;
    if (theme) {
        const label = add(details, "label", "Theme ");
        const select = add(label, "select");
        const themes = new Map([["system", "Follow device"], ["light", "Light"], ["dark", "Dark"]]);
        select.append(...[...themes].map(([value, title]) => new Option(title, value)));
        syncTheme = () => { select.value = theme.get(); };
        select.onchange = () => { if (themes.has(select.value)) theme.set(select.value); };
        document.addEventListener("themechange", syncTheme);
        syncTheme();
    }
    const label = add(details, "label");
    const grouping = add(label, "input");
    grouping.type = "checkbox";
    label.append(" Group repeated project notifications");
    try { grouping.checked = globalThis.sessionStorage.getItem(groupingKey) !== "separate"; }
    catch { grouping.checked = true; }
    grouping.onchange = () => {
        try { globalThis.sessionStorage.setItem(groupingKey, grouping.checked ? "group" : "separate"); }
        catch { /* A blocked browser store should not prevent changing the current view. */ }
        regroup();
    };
    return { grouping, dispose: () => { if (syncTheme) document.removeEventListener("themechange", syncTheme); } };
}

function healthNotices(parent, openSystem) {
    const details = add(parent, "details");
    details.className = "os-notice-health";
    add(details, "summary", "System health");
    const notice = add(details, "p");
    notice.setAttribute("role", "status");
    const refresh = add(details, "button", "Refresh health check");
    const open = add(details, "button", "Open System");
    refresh.type = open.type = "button";
    open.hidden = true;
    open.onclick = () => openSystem(open);
    let pending;
    async function load() {
        if (!details.open || pending) return;
        const current = new AbortController();
        pending = current;
        refresh.disabled = true;
        open.hidden = true;
        notice.textContent = "Checking console health…";
        try {
            const message = await consoleHealth(AbortSignal.any([current.signal, AbortSignal.timeout(8000)]));
            if (pending !== current) return;
            notice.textContent = `${message} Actor: Console health check · Source: System · Checked `;
            time(notice, Date.now());
            open.hidden = false;
        } catch {
            if (pending === current) notice.textContent = "Console health is unavailable.";
        } finally {
            if (pending === current) { pending = null; refresh.disabled = false; }
        }
    }
    function reset() { pending?.abort(); pending = null; refresh.disabled = false; open.hidden = true; notice.textContent = ""; }
    details.addEventListener("toggle", () => { if (details.open) load(); else reset(); });
    refresh.onclick = load;
    return reset;
}

export function notificationsPane(pane, projectsReady, { findPackage, openSystem }) {
    const shell = add(pane, "section");
    shell.className = "os-notice-center";
    add(shell, "p", "See recent project activity and check system, package and Worker notices. This view does not change approvals or tasks.");
    add(shell, "h3", "Project and Agent activity");
    const select = add(shell, "select");
    select.setAttribute("aria-label", "Notification project");
    select.disabled = true;
    select.append(new Option("Choose project", ""));
    const refresh = add(shell, "button", "Load notifications");
    refresh.type = "button";
    refresh.disabled = true;
    const status = add(shell, "p", "Loading available projects…");
    status.setAttribute("role", "status");
    const list = add(shell, "ol");
    list.className = "os-project-notices";
    let counter = 0;
    let projects = [];
    let disposed = false;
    projectsReady.then(listed => {
        if (disposed) return;
        projects = listed;
        select.append(...projects.map(project => new Option(project.title, project.projectId)));
        select.disabled = projects.length === 0;
        status.textContent = projects.length ? "Choose a project to see recent notifications." : "No projects for this session.";
    });
    let pending;
    let notices = null;
    const settings = quickSettings(shell, render);
    const resetHealth = healthNotices(shell, openSystem);
    const resetHistory = packageHistory(shell, findPackage);
    const resetWorker = validationPane(shell, { notices: true });
    function render() {
        if (notices === null) return;
        list.replaceChildren();
        const groups = new Map();
        for (const item of notices) {
            const actor = typeof item.actor === "string" && item.actor ? item.actor : "Not recorded";
            const outcome = item.type === "approval:resolved" && item.decision === "approved" ? "Approved" :
                item.type === "approval:resolved" && item.decision === "denied" ? "Denied" : null;
            const key = settings.grouping.checked ? JSON.stringify([item.type, actor, outcome]) : item.ordinal;
            if (groups.has(key)) groups.get(key).count++;
            else groups.set(key, { item, actor, outcome, count: 1 });
        }
        for (const { item, actor, outcome, count } of groups.values()) {
            const action = outcome ? `Approval decision: ${outcome}` : labels.get(item.type);
            const row = add(list, "li", `${action}${count > 1 ? ` (${count} notices)` : ""} · ${count > 1 ? "Latest: " : ""}`);
            time(row, item.at);
            row.append(` · Actor: ${actor} · Console project activity · `);
            const link = add(row, "a", "Open project");
            link.href = `/console?project=${encodeURIComponent(item.project_id)}`;
        }
        if (!notices.length) status.textContent = "No recent notifications for this project.";
        else if (groups.size !== notices.length) status.textContent = `${notices.length} recent notifications in ${groups.size} groups.`;
        else status.textContent = "Recent notifications for the selected project.";
    }
    select.onchange = () => {
        counter++;
        pending?.abort();
        notices = null;
        list.replaceChildren();
        refresh.disabled = !select.value;
        status.textContent = select.value ? "Select Load notifications." : "Choose a project to see recent notifications.";
    };
    refresh.onclick = async () => {
        const id = select.value;
        if (!projects.some(item => item.projectId === id)) return;
        const request = ++counter;
        pending = new AbortController();
        refresh.disabled = true;
        notices = null;
        list.replaceChildren();
        status.textContent = "Loading notifications…";
        try {
            const res = await apiFetch(`/api/projects/${encodeURIComponent(id)}/desktop-summary`, {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([pending.signal, AbortSignal.timeout(8000)])
            });
            if (!res.ok) throw new Error("Unavailable");
            const data = await res.json();
            if (request !== counter) return;
            if (data?.schemaVersion !== 1 || data.project_id !== id) throw new Error("Unavailable");
            notices = rowsFor(data, id);
            render();
        } catch {
            if (request === counter) status.textContent = "Notifications for this project are unavailable.";
        } finally {
            if (request === counter) refresh.disabled = false;
        }
    };
    return { dispose: () => {
        disposed = true;
        counter++;
        pending?.abort();
        resetHistory();
        resetWorker();
        resetHealth();
        settings.dispose();
    } };
}
