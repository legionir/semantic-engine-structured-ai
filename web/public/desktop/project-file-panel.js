import { OS } from "./sdk.js";
import { projectTerminalUrl } from "../app/project-terminal-intents.js";

export function element(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function fileMessage(path, code, { noun, limitKiB, button, invalid }) {
    if (code === "STORAGE_FORBIDDEN") return `${noun} is unavailable. File access requires Console admin and must be enabled.`;
    if (code === "STORAGE_NOT_FOUND") return `${path} is not available in this project. No other path was opened.`;
    if (code === "STORAGE_TOO_LARGE") return `${path} exceeds the ${limitKiB} KiB preview limit.`;
    if (invalid && Object.hasOwn(invalid, code)) return `${path} ${invalid[code]}`;
    return `${path} could not be read. Try ${button} again.`;
}

// Suggested paths, not an index. Never list files or make a read until the
// operator explicitly chooses one. Keep the exact backend file-policy gate.
export function projectFilePanel(parent, projectId, spec) {
    const storage = OS.storage.project(projectId);
    const details = element(parent, "details");
    details.className = `os-project-directory ${spec.className}`;
    element(details, "summary", spec.title);
    element(details, "p", spec.instructions);
    if (spec.terminalWorkflow) {
        const href = projectTerminalUrl(projectId, spec.terminalWorkflow);
        if (href) {
            const link = element(element(details, "p", ""), "a", "Open project Terminal in Console");
            link.href = href;
            link.target = "_blank";
            link.rel = "noopener";
        }
    }
    const controls = element(details, "div");
    controls.className = "os-project-file-controls";
    const label = element(controls, "label", spec.label);
    const selector = element(label, "select");
    for (const path of spec.paths) selector.add(new Option(path, path));
    const read = element(controls, "button", spec.button);
    read.type = "button";
    const status = element(details, "p", spec.empty);
    status.setAttribute("role", "status");
    const content = element(details, "div");
    let pending;
    let disposed = false;

    function clear() {
        pending?.abort();
        pending = undefined;
        content.replaceChildren();
        status.textContent = spec.empty;
        read.disabled = false;
    }

    async function show() {
        if (disposed || !details.open || pending) return;
        const selected = selector.value;
        if (!spec.paths.includes(selected)) return;
        const control = new AbortController();
        pending = control;
        content.replaceChildren();
        status.textContent = `Loading ${selected}…`;
        read.disabled = true;
        try {
            const bytes = await storage.readBytes(selected, spec.limitKiB * 1024, control.signal);
            if (pending !== control || !details.open) return;
            status.textContent = spec.render(content, selected, bytes);
        } catch (error) {
            if (pending === control && details.open) {
                content.replaceChildren();
                status.textContent = fileMessage(selected, error.code, spec);
            }
        } finally {
            if (pending === control) {
                pending = undefined;
                read.disabled = false;
            }
        }
    }

    selector.addEventListener("change", clear);
    details.addEventListener("toggle", () => { if (!details.open) clear(); });
    read.addEventListener("click", show);
    return { hide: clear, dispose() { disposed = true; clear(); } };
}

// Shared local filter and paging for data already selected and parsed by a
// report pane. Row rendering is limited to the caller's chosen display fields.
export function projectReportList(parent, entries, spec) {
    const label = element(parent, "label", spec.label);
    label.className = "os-project-api-filter";
    const field = element(label, "input");
    field.type = "search";
    field.maxLength = 80;
    field.placeholder = spec.placeholder;
    const range = element(parent, "p");
    range.setAttribute("role", "status");
    const list = element(parent, "ul");
    list.className = "os-project-api-operations";
    if (spec.ariaLabel) list.setAttribute("aria-label", spec.ariaLabel);
    const nav = element(parent, "div");
    nav.className = "os-project-api-pages";
    const back = element(nav, "button", `Previous ${spec.noun}`);
    const next = element(nav, "button", `Next ${spec.noun}`);
    next.type = back.type = "button";
    const perPage = 25;
    let page = 0;

    function draw() {
        const term = field.value.trim().toLowerCase();
        const matches = entries.filter(row => spec.match(row).toLowerCase().includes(term));
        const start = page * perPage;
        const end = Math.min(start + perPage, matches.length);
        list.replaceChildren();
        for (const row of matches.slice(start, end)) spec.render(element(list, "li"), row);
        const countLabel = matches.length === 1 && spec.countLabelSingular ? spec.countLabelSingular : spec.countLabel;
        const shown = start + 1 === end && spec.countLabelSingular ? `${end}` : `${start + 1} to ${end}`;
        range.textContent = matches.length ? `Showing ${shown} of ${matches.length} ${countLabel}.` : spec.empty;
        back.disabled = start === 0;
        next.disabled = end >= matches.length;
        nav.hidden = back.disabled && next.disabled;
    }
    field.addEventListener("input", () => { page = 0; draw(); });
    back.addEventListener("click", () => { if (page > 0) { page--; draw(); } });
    next.addEventListener("click", () => { if (!next.disabled) { page++; draw(); } });
    draw();
}
