import { element, projectFilePanel, projectReportList } from "./project-file-panel.js";
import { summarizeCtags } from "./ctags-summary.mjs";

const paths = Object.freeze(["tags.jsonl", "reports/tags.jsonl"]);

function resultList(container, symbols) {
    projectReportList(container, symbols, {
        label: "Filter names and files", placeholder: "Example: loadRecord", ariaLabel: "Recorded symbols",
        noun: "symbols", countLabel: "recorded symbols", empty: "No matching symbols in this saved index.",
        match: ({ name, path, scope, kind }) => `${name} ${path} ${scope} ${kind}`,
        render(li, { name, path, line, kind, scope }) {
            element(li, "code", name).className = "os-project-api-operation";
            element(li, "span", line === null ? path : `${path}:${line}`);
            if (kind || scope) element(li, "span", [kind, scope].filter(Boolean).join(" · "));
        }
    });
}

export function projectSymbols(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-symbols", title: "Code index", noun: "The code index", limitKiB: 256,
        terminalWorkflow: "code-index",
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
