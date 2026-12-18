import { element, projectFilePanel, projectReportList } from "./project-file-panel.js";
import { summarizeOpenAPI } from "./openapi-summary.mjs";

const paths = Object.freeze(["openapi.json", "docs/openapi.json"]);

function parametersAndResponses(li, details) {
    if (!details) return;
    const panel = element(li, "details");
    panel.className = "os-project-operation-details";
    element(panel, "summary", "Parameters and responses");
    if (details.parameters.length) {
        element(panel, "h5", "Inline parameters");
        const list = element(panel, "ul");
        for (const item of details.parameters) {
            const row = element(list, "li");
            element(row, "code", item.name);
            row.append(` · ${item.in}${item.required ? " · required" : ""}`);
        }
    }
    if (details.responses.length) {
        element(panel, "h5", "Declared responses");
        const list = element(panel, "ul");
        for (const item of details.responses) {
            const row = element(list, "li");
            element(row, "code", item.code);
            if (item.referenced) row.append(" · referenced definition not opened");
        }
    }
    if (details.limited) element(panel, "p", "Some entries were not shown. Referenced, invalid or excess entries are omitted.");
}

function operationsPane(container, entries) {
    projectReportList(container, entries, {
        label: "Filter methods and paths", placeholder: "Example: GET /items", noun: "operations", countLabel: "inline operations",
        empty: "No matching operations in this saved reference.", match: ({ method, path, title }) => `${method} ${path} ${title}`,
        render(li, { method, path, title, deprecated, details }) {
            element(li, "code", `${method} ${path}`).className = "os-project-api-operation";
            if (title) element(li, "span", title);
            if (deprecated) element(li, "span", "Deprecated");
            parametersAndResponses(li, details);
        }
    });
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
