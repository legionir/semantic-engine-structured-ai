import { apiFetch } from "../app/auth-transport.js";
import { formatValue } from "../home/widgets.js";

function make(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

async function get(route) {
    const response = await apiFetch(route, { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Widgets unavailable");
    return response.json();
}

function showWidget(container, widget) {
    if (!widget || typeof widget.id !== "string" || typeof widget.title !== "string") return;
    const card = make(container, "article");
    make(card, "h4", widget.title);
    if (typeof widget.text === "string") make(card, "p", widget.text);
    if (!widget.source) return;
    const button = make(card, "button", "Load values");
    button.type = "button";
    const values = make(card, "div");
    values.setAttribute("role", "status");
    button.onclick = async () => {
        button.disabled = true;
        values.textContent = "Loading widget values…";
        try {
            const data = await get(`/api/dashboard/widgets/${encodeURIComponent(widget.id)}/data`);
            if (!data.ok) throw new Error("Source unavailable");
            values.replaceChildren();
            const fields = Array.isArray(widget.fields) ? widget.fields.slice(0, 12) : [];
            const rows = widget.display === "list" ? (Array.isArray(data.rows) ? data.rows.slice(0, 12) : []) : [data.values || []];
            if (!rows.length) make(values, "p", "Nothing to show.");
            for (const row of rows) {
                const list = make(values, "dl");
                fields.forEach((spec, index) => {
                    make(list, "dt", spec.label);
                    make(list, "dd", formatValue(row[index], spec));
                });
            }
            if (data.stale) make(values, "p", "Showing the last saved values.");
        } catch {
            values.textContent = "This widget's values aren’t available.";
        } finally {
            button.disabled = false;
        }
    };
}

export function widgetsPane(pane) {
    const shell = make(pane, "section");
    shell.className = "os-widget-list";
    const link = make(shell, "a", "Open Home to manage widgets");
    link.href = "/";
    const status = make(shell, "p", "Loading widget definitions…");
    status.setAttribute("role", "status");
    const content = make(shell, "div");
    get("/api/dashboard").then(data => {
        const sections = Array.isArray(data.sections) ? data.sections.slice(0, 20) : [];
        for (const section of sections) {
            const group = make(content, "section");
            make(group, "h3", section.name);
            const list = Array.isArray(section.widgets) ? section.widgets.slice(0, 30) : [];
            for (const widget of list) showWidget(group, widget);
        }
        status.textContent = sections.length ? "Widget values load only when requested." : "No widgets to display.";
        if (Array.isArray(data.errors) && data.errors.length) make(content, "p", "Some widgets could not be read. Open Home for details.");
    }).catch(() => { status.textContent = "Widgets are unavailable here. Open Home to try again."; });
}
