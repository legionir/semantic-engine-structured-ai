import { OS } from "./sdk.js";

const MAX_DOC_BYTES = 128 * 1024;
const files = Object.freeze(["README.md", "docs/README.md", "CONTRIBUTING.md", "CHANGELOG.md"]);
const instructions = "Select one of these common Markdown files to preview it as plain text. Use Files preview for other paths.";

function element(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

function docText(bytes) {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (cause) { throw Object.assign(new Error("Not supported text", { cause }), { code: "DOCS_NOT_TEXT" }); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
        throw Object.assign(new Error("Not supported text"), { code: "DOCS_NOT_TEXT" });
    }
    return text;
}

function message(path, code) {
    if (code === "STORAGE_FORBIDDEN") return "Documentation is unavailable. File access requires Console admin and must be enabled.";
    if (code === "STORAGE_NOT_FOUND") return `${path} is not available in this project. No other path was opened.`;
    if (code === "STORAGE_TOO_LARGE") return `${path} exceeds the 128 KiB preview limit.`;
    if (code === "DOCS_NOT_TEXT") return `${path} is not supported UTF-8 text.`;
    return `${path} could not be read. Try Preview document again.`;
}

// These are suggestions, not an index. Never list the project or open a file
// before the operator chooses it. The backend file authorization is unchanged.
export function projectDocs(parent, projectId) {
    const storage = OS.storage.project(projectId);
    const details = element(parent, "details");
    details.className = "os-project-directory os-project-docs";
    element(details, "summary", "Documentation");
    element(details, "p", instructions);
    const controls = element(details, "div");
    controls.className = "os-project-docs-controls";
    const label = element(controls, "label", "Document");
    const selector = element(label, "select");
    for (const path of files) selector.add(new Option(path, path));
    const read = element(controls, "button", "Preview document");
    read.type = "button";
    const status = element(details, "p", "No document opened.");
    status.setAttribute("role", "status");
    const content = element(details, "div");
    let pending;
    let disposed = false;

    function clear() {
        pending?.abort();
        pending = undefined;
        content.replaceChildren();
        status.textContent = "No document opened.";
        read.disabled = false;
    }

    async function show() {
        if (disposed || !details.open || pending) return;
        const selected = selector.value;
        if (!files.includes(selected)) return;
        const control = new AbortController();
        pending = control;
        content.replaceChildren();
        status.textContent = `Loading ${selected}…`;
        read.disabled = true;
        try {
            const bytes = await storage.readBytes(selected, MAX_DOC_BYTES, control.signal);
            if (pending !== control || !details.open) return;
            const text = docText(bytes);
            status.textContent = text ? `${selected} · Read-only text` : `${selected} is empty.`;
            if (text) {
                const result = element(content, "pre", text);
                result.tabIndex = 0;
                result.setAttribute("aria-label", `${selected} preview`);
            }
            const link = element(content, "a", "Open this document in the Console editor");
            link.href = `/console?${new URLSearchParams({ project: projectId, open: "project-text", file: selected })}`;
            link.target = "_blank";
            link.rel = "noopener";
        } catch (error) {
            if (pending === control && details.open) status.textContent = message(selected, error.code);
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
