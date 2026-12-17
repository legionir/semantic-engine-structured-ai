import { apiFetch } from "../app/auth-transport.js";
import { packageHistory } from "./package-history.js";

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

export function notificationsPane(pane, projectsReady, findPackage) {
    const shell = add(pane, "section");
    shell.className = "os-notice-center";
    add(shell, "p", "Read recent notifications for a project you can access. This view does not change approvals or tasks.");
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
    const resetHistory = packageHistory(shell, findPackage);
    select.onchange = () => {
        counter++;
        pending?.abort();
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
            const seen = new Set();
            for (const item of (Array.isArray(data.events) ? data.events : []).slice(0, 20)) {
                if (item?.project_id !== id || !labels.has(item.type) || item.source !== "console-project" || !Number.isSafeInteger(item.ordinal) || !Number.isSafeInteger(item.at)) continue;
                const at = new Date(item.at);
                if (Number.isNaN(at.valueOf())) continue;
                const key = item.ordinal;
                if (seen.has(key)) continue;
                seen.add(key);
                const actor = item.actor ? ` · Actor: ${item.actor}` : "";
                const row = add(list, "li", `${labels.get(item.type)} · ${at.toLocaleString()}${actor} · Console project activity `);
                const link = add(row, "a", "Open project");
                link.href = `/console?project=${encodeURIComponent(id)}`;
                if (seen.size >= 20) break;
            }
            status.textContent = seen.size ? "Recent notifications for the selected project." : "No recent notifications for this project.";
        } catch {
            if (request === counter) status.textContent = "Notifications for this project are unavailable.";
        } finally {
            if (request === counter) refresh.disabled = false;
        }
    };
    return { dispose: () => { disposed = true; counter++; pending?.abort(); resetHistory(); } };
}
