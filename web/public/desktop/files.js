import { apiFetch } from "../app/auth-transport.js";

function create(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function projectFiles(parent, projectId) {
    const details = create(parent, "details");
    details.className = "os-project-files";
    create(details, "summary", "Files preview");
    const status = create(details, "p", "Open to browse files for this project.");
    status.setAttribute("role", "status");
    const filter = create(details, "input");
    filter.type = "search";
    filter.maxLength = 100;
    filter.setAttribute("aria-label", "Filter current folder");
    filter.placeholder = "Filter current folder";
    const up = create(details, "button", "Parent folder");
    up.type = "button";
    const entries = create(details, "ul");
    const preview = create(details, "pre");
    preview.hidden = true;
    preview.setAttribute("aria-label", "Text file preview");
    let current = null;
    let operation = 0;

    async function get(endpoint, path) {
        const query = new URLSearchParams({ projectId, path });
        const response = await apiFetch(`${endpoint}?${query}`, {
            cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) throw new Error("Unavailable");
        return response.json();
    }

    function draw() {
        entries.replaceChildren();
        up.disabled = !current?.parent;
        if (!current) return;
        const term = filter.value.trim().toLowerCase();
        const usable = current.entries.filter(row => typeof row?.name === "string" && typeof row.path === "string" &&
            (row.type === "directory" || row.type === "file") && row.name.toLowerCase().includes(term));
        for (const row of usable.slice(0, 120)) {
            const li = create(entries, "li");
            const button = create(li, "button", row.type === "directory" ? `${row.name}/` : row.name);
            button.type = "button";
            button.onclick = () => row.type === "directory" ? folder(row.path) : file(row);
        }
        status.textContent = `${current.path === "." ? "Project root" : current.path}: ${usable.length} matching item${usable.length === 1 ? "" : "s"}${current.truncated || usable.length > 120 ? " (preview is limited)" : ""}.`;
    }

    async function folder(path) {
        const request = ++operation;
        status.textContent = "Loading folder…";
        current = null;
        preview.hidden = true;
        preview.textContent = "";
        draw();
        try {
            const next = await get("/api/files", path);
            if (request !== operation) return;
            if (typeof next.path !== "string" || !Array.isArray(next.entries)) throw new Error("Unavailable");
            current = next;
            draw();
        } catch {
            if (request === operation) status.textContent = "Files are unavailable here. Use the project's console if your session has file access.";
        }
    }

    async function file(row) {
        const request = ++operation;
        preview.hidden = false;
        if (!/\.(txt|md|json|csv|log)$/i.test(row.name) || !Number.isSafeInteger(row.size) || row.size > 256 * 1024) {
            preview.textContent = "Use the console to open this file type or size.";
            return;
        }
        preview.textContent = "Loading text preview…";
        try {
            const data = await get("/api/files/content", row.path);
            if (request !== operation) return;
            preview.textContent = typeof data.content === "string"
                ? `${data.content.slice(0, 24000)}${data.content.length > 24000 ? "\n[Preview clipped]" : ""}`
                : "This file does not have a text preview here.";
        } catch {
            if (request === operation) preview.textContent = "Text preview unavailable.";
        }
    }

    up.disabled = true;
    up.onclick = () => { if (current?.parent) folder(current.parent); };
    filter.oninput = draw;
    details.addEventListener("toggle", () => { if (details.open && !current) folder("."); });
}
