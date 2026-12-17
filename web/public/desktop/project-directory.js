import { apiFetch } from "../app/auth-transport.js";

function append(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

function panel(parent, projectId, spec) {
    const details = append(parent, "details");
    details.className = `os-project-directory os-project-${spec.key}`;
    append(details, "summary", spec.title);
    const status = append(details, "p", `Open to load ${spec.title.toLowerCase()}.`);
    status.setAttribute("role", "status");
    const refresh = append(details, "button", "Refresh");
    refresh.type = "button";
    const list = append(details, "ul");
    let loaded = false;
    async function load() {
        if (refresh.disabled) return;
        refresh.disabled = true;
        list.replaceChildren();
        status.textContent = "Loading…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/${spec.key}`, {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000)
            });
            if (!response.ok) throw new Error("Request failed");
            const data = await response.json();
            if (data?.project_id !== projectId || !Array.isArray(data[spec.key])) throw new Error("Unknown project");
            const entries = data[spec.key].filter(item => spec.allow(item, projectId)).slice(0, 20);
            for (const item of entries) append(list, "li", spec.format(item));
            status.textContent = entries.length ? `${entries.length} shown.` : spec.empty;
            loaded = true;
        } catch {
            status.textContent = "Unavailable in this session.";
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

export function projectDirectory(parent, id) {
    panel(parent, id, {
        key: "agents", title: "Project agents", empty: "No project agents are configured.",
        allow: item => Boolean(item && typeof item.name === "string"), format: item => item.name.slice(0, 100)
    });
    panel(parent, id, {
        key: "sessions", title: "Saved sessions", empty: "No saved sessions for this project.",
        allow: (item, projectId) => Boolean(item && typeof item.title === "string" && item.project_id === projectId), format: sessionLabel
    });
}
