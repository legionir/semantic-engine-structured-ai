import { element, projectFilePanel } from "./project-file-panel.js";
import { summarizeCtags } from "./ctags-summary.mjs";

const paths = Object.freeze(["tags.jsonl", "reports/tags.jsonl"]);
const perPage = 25;

function resultList(container, symbols) {
    const label = element(container, "label", "Filter names and files");
    label.className = "os-project-api-filter";
    const filter = element(label, "input");
    filter.type = "search";
    filter.maxLength = 80;
    filter.placeholder = "Example: loadRecord";
    const range = element(container, "p");
    range.setAttribute("role", "status");
    const list = element(container, "ul");
    list.className = "os-project-api-operations";
    list.setAttribute("aria-label", "Recorded symbols");
    const nav = element(container, "div");
    nav.className = "os-project-api-pages";
    const back = element(nav, "button", "Previous symbols");
    const next = element(nav, "button", "Next symbols");
    next.type = back.type = "button";
    let page = 0;

    function draw() {
        const term = filter.value.trim().toLowerCase();
        const shown = symbols.filter(row => `${row.name} ${row.path} ${row.scope} ${row.kind}`.toLowerCase().includes(term));
        const start = page * perPage;
        const end = Math.min(start + perPage, shown.length);
        list.replaceChildren();
        for (const { name, path, line, kind, scope } of shown.slice(start, end)) {
            const li = element(list, "li");
            const code = element(li, "code", name);
            code.className = "os-project-api-operation";
            element(li, "span", line === null ? path : `${path}:${line}`);
            if (kind || scope) element(li, "span", [kind, scope].filter(Boolean).join(" · "));
        }
        range.textContent = shown.length ? `Showing ${start + 1} to ${end} of ${shown.length} recorded symbols.` : "No matching symbols in this saved index.";
        back.disabled = start === 0;
        next.disabled = end >= shown.length;
        nav.hidden = back.disabled && next.disabled;
    }
    filter.addEventListener("input", () => { page = 0; draw(); });
    back.addEventListener("click", () => { if (page > 0) { page--; draw(); } });
    next.addEventListener("click", () => { if (!next.disabled) { page++; draw(); } });
    draw();
}

export function projectSymbols(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-symbols", title: "Code index", noun: "The code index", limitKiB: 256,
        instructions: "Read a saved Universal Ctags JSON Lines index. This does not scan source files or follow paths from the report.",
        label: "Index file", button: "Show symbols", empty: "No code index opened.", invalid: { CTAGS_INVALID: "is not a supported, bounded Ctags JSON Lines index." },
        render(content, selected, bytes) {
            const index = summarizeCtags(bytes);
            if (index.ignored) element(content, "p", `${index.ignored} ${index.ignored === 1 ? "record was" : "records were"} omitted because of an unsupported name, path or line.`);
            if (index.symbols.length) resultList(content, index.symbols);
            else element(content, "p", "No supported symbols in this saved index.");
            return `${selected} · Saved code index`;
        }
    });
}
