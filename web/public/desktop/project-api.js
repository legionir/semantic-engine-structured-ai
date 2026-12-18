import { element, projectFilePanel } from "./project-file-panel.js";
import { summarizeOpenAPI } from "./openapi-summary.mjs";

const paths = Object.freeze(["openapi.json", "docs/openapi.json"]);
const perPage = 25;

function operationsPane(container, entries) {
    const label = element(container, "label", "Filter methods and paths");
    label.className = "os-project-api-filter";
    const field = element(label, "input");
    field.type = "search";
    field.maxLength = 80;
    field.placeholder = "Example: GET /items";
    const range = element(container, "p");
    range.setAttribute("role", "status");
    const list = element(container, "ul");
    list.className = "os-project-api-operations";
    const nav = element(container, "div");
    nav.className = "os-project-api-pages";
    const back = element(nav, "button", "Previous operations");
    const next = element(nav, "button", "Next operations");
    next.type = back.type = "button";
    let page = 0;

    function draw() {
        const term = field.value.trim().toLowerCase();
        const items = entries.filter(entry => `${entry.method} ${entry.path} ${entry.title}`.toLowerCase().includes(term));
        const start = page * perPage;
        const end = Math.min(start + perPage, items.length);
        list.replaceChildren();
        for (const entry of items.slice(start, end)) {
            const li = element(list, "li");
            const code = element(li, "code", `${entry.method} ${entry.path}`);
            code.className = "os-project-api-operation";
            if (entry.title) element(li, "span", entry.title);
            if (entry.deprecated) element(li, "span", "Deprecated");
        }
        range.textContent = items.length ? `Showing ${start + 1} to ${end} of ${items.length} inline operations.` : "No matching operations in this saved reference.";
        back.disabled = start === 0;
        next.disabled = end >= items.length;
        nav.hidden = back.disabled && next.disabled;
    }
    field.addEventListener("input", () => { page = 0; draw(); });
    back.addEventListener("click", () => { if (page > 0) { page--; draw(); } });
    next.addEventListener("click", () => { if (!next.disabled) { page++; draw(); } });
    draw();
}

export function projectApi(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-api", title: "API reference", noun: "The API reference", limitKiB: 256,
        instructions: "Read a saved OpenAPI JSON file from this project. No API calls are sent and references are not followed.",
        label: "Specification", button: "Show operations", empty: "No API reference opened.", invalid: { OPENAPI_INVALID: "is not supported OpenAPI 3.0 or 3.1 JSON." },
        render(content, selected, bytes) {
            const reference = summarizeOpenAPI(bytes);
            element(content, "h4", reference.title);
            element(content, "p", `Document version ${reference.version} · OpenAPI ${reference.openapi}`);
            if (reference.referenced) element(content, "p", `${reference.referenced} referenced ${reference.referenced === 1 ? "entry was" : "entries were"} not opened.`);
            if (reference.operations.length) operationsPane(content, reference.operations);
            else element(content, "p", "No inline operations in this saved reference.");
            return `${selected} · Saved API reference`;
        }
    });
}
