import { apiFetch } from "../app/auth-transport.js";
import { formatValue } from "../home/widgets.js";

const pageSize = 20;
const view = "?view=desktop-widgets";

function make(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

async function get(route, signal) {
    const response = await apiFetch(route + view, { cache: "no-store", credentials: "same-origin",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    if (!response.ok) throw new Error("Widgets unavailable");
    return response.json();
}

function safeLink(raw) {
    if (typeof raw !== "string" || !URL.canParse(raw)) return null;
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
}

function writeValues(container, widget, data) {
    const fields = Array.isArray(widget.fields) ? widget.fields : [];
    if (widget.display === "list") {
        if (!Array.isArray(data.rows) || !data.rows.length) { make(container, "p", "Nothing to show."); return; }
        const scroll = make(container, "div");
        scroll.className = "os-widget-values";
        scroll.tabIndex = 0;
        scroll.setAttribute("role", "region");
        scroll.setAttribute("aria-label", `${widget.title} values`);
        const table = make(scroll, "table");
        const heading = make(make(table, "thead"), "tr");
        for (const field of fields) make(heading, "th", field.label).scope = "col";
        const body = make(table, "tbody");
        for (const row of data.rows) {
            const line = make(body, "tr");
            fields.forEach((field, index) => make(line, "td", formatValue(row?.[index], field)));
        }
    } else {
        const list = make(container, "dl");
        fields.forEach((field, index) => {
            make(list, "dt", field.label);
            make(list, "dd", formatValue(data.values?.[index], field));
        });
    }
}

function showWidget(container, widget, signal) {
    if (!widget || typeof widget.id !== "string" || typeof widget.title !== "string") return;
    const card = make(container, "article");
    const heading = make(card, "h4");
    const href = safeLink(widget.link);
    if (href) {
        const link = make(heading, "a", widget.title);
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
    } else heading.textContent = widget.title;
    if (typeof widget.text === "string") make(card, "p", widget.text);
    if (widget.source !== true) return;
    const button = make(card, "button", "Load values");
    button.type = "button";
    const status = make(card, "p");
    status.setAttribute("role", "status");
    const values = make(card, "div");
    button.onclick = async () => {
        if (button.getAttribute("aria-disabled") === "true") return;
        button.setAttribute("aria-disabled", "true");
        status.textContent = "Loading widget values…";
        try {
            const data = await get(`/api/dashboard/widgets/${encodeURIComponent(widget.id)}/data`, signal);
            if (!data.ok) throw new Error("Source unavailable");
            const rendered = document.createDocumentFragment();
            writeValues(rendered, widget, data);
            values.replaceChildren(rendered);
            status.textContent = data.stale ? "Showing the last saved values." : "Widget values loaded.";
        } catch {
            if (signal.aborted) return;
            status.textContent = values.childElementCount ? "This widget couldn’t refresh. Showing the previous values." : "This widget's values aren’t available.";
        } finally { button.removeAttribute("aria-disabled"); }
    };
}

export function widgetsPane(pane) {
    const controller = new AbortController();
    const { signal } = controller;
    const shell = make(pane, "section");
    shell.className = "os-widget-list";
    const link = make(shell, "a", "Open Home to manage widgets");
    link.href = "/";
    const status = make(shell, "p", "Loading widget definitions…");
    status.setAttribute("role", "status");
    const nav = make(shell, "div");
    nav.className = "os-widget-pages";
    nav.hidden = true;
    const previous = make(nav, "button", "Previous widgets");
    const range = make(nav, "p");
    range.setAttribute("role", "status");
    const next = make(nav, "button", "Next widgets");
    const content = make(shell, "div");
    previous.type = next.type = "button";
    let page = 0;
    let items = [];
    function paint(focusButton) {
        content.replaceChildren();
        let section = null;
        let group;
        const start = page * pageSize;
        for (const item of items.slice(start, start + pageSize)) {
            if (item.name !== section) {
                section = item.name;
                group = make(content, "section");
                make(group, "h3", section);
            }
            showWidget(group, item.widget, signal);
        }
        nav.hidden = items.length <= pageSize;
        previous.disabled = page === 0;
        next.disabled = start + pageSize >= items.length;
        range.textContent = `Widgets ${start + 1}–${Math.min(start + pageSize, items.length)} of ${items.length}`;
        if (focusButton?.disabled) (focusButton === next ? previous : next).focus();
    }
    previous.onclick = () => { if (page > 0) { page--; paint(previous); } };
    next.onclick = () => { if ((page + 1) * pageSize < items.length) { page++; paint(next); } };
    get("/api/dashboard", signal).then(data => {
        if (signal.aborted) return;
        if (data.enabled === false) { status.textContent = "The Desktop widget adapter is disabled. Your existing Home widgets are unchanged."; return; }
        const sections = Array.isArray(data.sections) ? data.sections : [];
        items = sections.flatMap(section => Array.isArray(section?.widgets) ? section.widgets.map(widget => ({ name: section.name || "Widgets", widget })) : []);
        if (items.length) paint();
        status.textContent = items.length ? "Widget values load only when requested." : "No widgets to display.";
        if (data.unavailableCount > 0) status.textContent += " Some widget definitions could not be read. Open Home for details.";
    }).catch(() => { if (!signal.aborted) status.textContent = "Widgets are unavailable here. Open Home to try again."; });
    return { dispose: () => controller.abort() };
}
