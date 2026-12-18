import { element, projectFilePanel } from "./project-file-panel.js";

const paths = Object.freeze(["README.md", "docs/README.md", "CONTRIBUTING.md", "CHANGELOG.md"]);
const notText = cause => Object.assign(new Error("Not supported text", { cause }), { code: "DOCS_NOT_TEXT" });

function docText(bytes) {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (cause) { throw notText(cause); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw notText();
    return text;
}

export function projectDocs(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-docs", title: "Documentation", noun: "Documentation", limitKiB: 128,
        instructions: "Select one of these common Markdown files to preview it as plain text. Use Files preview for other paths.",
        label: "Document", button: "Preview document", empty: "No document opened.", invalid: { DOCS_NOT_TEXT: "is not supported UTF-8 text." },
        render(content, selected, bytes) {
            const text = docText(bytes);
            if (text) {
                const result = element(content, "pre", text);
                result.tabIndex = 0;
                result.setAttribute("aria-label", `${selected} preview`);
            }
            const link = element(content, "a", "Open this document in the Console editor");
            link.href = `/console?${new URLSearchParams({ project: projectId, open: "project-text", file: selected })}`;
            link.target = "_blank";
            link.rel = "noopener";
            return text ? `${selected} · Read-only text` : `${selected} is empty.`;
        }
    });
}
