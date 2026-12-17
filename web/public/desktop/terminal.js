import { apiFetch } from "../app/auth-transport.js";

function make(root, type, label) {
    const node = document.createElement(type);
    if (label) node.textContent = label;
    root.append(node);
    return node;
}

export function terminalPane(pane, projects) {
    const area = make(pane, "section");
    area.className = "os-terminal-link";
    make(area, "p", "Open the existing Console terminal for a project. This window does not start or attach to a shell.");
    const status = make(area, "p", "Checking the existing Console terminal…");
    status.setAttribute("role", "status");
    const select = make(area, "select");
    select.setAttribute("aria-label", "Terminal project");
    select.hidden = true;
    select.append(new Option("Choose project", ""), ...projects.map(project => new Option(project.title, project.projectId)));
    const open = make(area, "a", "Open terminal in Console");
    open.hidden = true;
    select.onchange = () => {
        const id = select.value;
        if (!projects.some(project => project.projectId === id)) {
            open.hidden = true;
            open.removeAttribute("href");
            return;
        }
        const query = new URLSearchParams({ project: id, open: "terminal" });
        open.href = `/console?${query}`;
        open.hidden = false;
    };
    apiFetch("/api/terminal", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) }).then(response => {
        if (!response.ok) throw new Error("Terminal unavailable");
        // No terminal output, paths or sessions are displayed in the Desktop app.
        response.body?.cancel().catch(() => {});
        status.textContent = projects.length ? "Choose a project. Opening its terminal can start a shell in the Console." : "No projects for this session.";
        select.hidden = projects.length === 0;
    }).catch(() => { status.textContent = "The Console terminal is unavailable for this session."; });
}
