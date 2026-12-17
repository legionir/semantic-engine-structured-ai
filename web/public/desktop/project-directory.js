import { apiFetch } from "../app/auth-transport.js";

function append(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

function panel(parent, projectId, spec, signal) {
    const details = append(parent, "details");
    details.className = `os-project-directory os-project-${spec.key}`;
    append(details, "summary", spec.title);
    for (const [label, href] of spec.links || []) append(details, "a", label).href = href;
    const status = append(details, "p", `Open to load ${spec.title.toLowerCase()}.`);
    status.setAttribute("role", "status");
    const refresh = append(details, "button", "Refresh");
    refresh.type = "button";
    const list = append(details, "ul");
    let loaded = false;
    async function load() {
        if (refresh.disabled || signal.aborted) return;
        refresh.disabled = true;
        list.replaceChildren();
        status.textContent = "Loading…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/${spec.key}`, {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
            });
            if (!response.ok) throw new Error("Request failed");
            const data = await response.json();
            if (data?.project_id !== projectId || !Array.isArray(data[spec.key]) || (spec.versioned && data.schemaVersion !== 1)) throw new Error("Unknown project");
            if (signal.aborted) return;
            const entries = data[spec.key].filter(item => spec.allow(item, projectId)).slice(0, 20);
            for (const item of entries) append(list, "li", spec.format(item));
            status.textContent = entries.length ? `${entries.length} shown.${data.truncated ? " The list is limited to the latest entries." : ""}` : spec.empty;
            loaded = true;
        } catch {
            if (!signal.aborted) status.textContent = "Unavailable in this session.";
        } finally {
            refresh.disabled = false;
        }
    }
    details.addEventListener("toggle", () => { if (details.open && !loaded) load(); });
    refresh.addEventListener("click", load);
}

function sessionLabel(item) {
    const base = item.title.trim().slice(0, 90) || "Untitled session";
    const date = new Date(item.updated_at);
    return (typeof item.updated_at === "string" || Number.isSafeInteger(item.updated_at)) && !Number.isNaN(date.valueOf())
        ? `${base} · ${date.toLocaleDateString()}` : base;
}

const jobStatus = new Map([["queued", "Queued"], ["running", "Running"], ["done", "Done"], ["failed", "Failed"], ["cancelled", "Canceled"], ["planned", "Planned"]]);

export function projectDirectory(parent, id, dashboard, signal) {
    panel(parent, id, {
        key: "agents", versioned: true, title: "Project agents", empty: "No project agents are configured.",
        allow: item => Boolean(item && typeof item.name === "string"), format: item => item.name.slice(0, 100)
    }, signal);
    panel(parent, id, {
        key: "jobs", versioned: true, title: "Tasks and tracked Console jobs", empty: "No tracked Console jobs for this project.",
        links: [["Open plan in Console", dashboard("plan")], ["Open Agent Runs in Console", dashboard("runs")]],
        allow: (item, projectId) => item?.project_id === projectId && typeof item.job_id === "string" && /^[a-f0-9-]{36}$/.test(item.job_id) && jobStatus.has(item.status),
        format: item => `${jobStatus.get(item.status)} · ${item.job_id}`
    }, signal);
    panel(parent, id, {
        key: "sessions", title: "Saved sessions", empty: "No saved sessions for this project.",
        links: [["Open sessions in Console", dashboard("sessions")]],
        allow: (item, projectId) => Boolean(item && typeof item.title === "string" && item.project_id === projectId), format: sessionLabel
    }, signal);
}
