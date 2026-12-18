import { confirmDialog } from "./operator-api.js";

const limit = 2048;

function block(root, title, text, truncated, note) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = title;
    const sample = document.createElement("pre");
    sample.dir = "auto";
    sample.tabIndex = 0;
    sample.setAttribute("aria-label", title);
    sample.textContent = text || "(Empty file)";
    section.append(heading, sample);
    if (truncated) {
        const hint = document.createElement("p");
        hint.textContent = note;
        section.append(hint);
    }
    root.append(section);
}

export function reviewEditorOverwrite(path, project, draft, current) {
    if (typeof document === "undefined" || typeof current?.text !== "string" || current.text.length > limit ||
        typeof current.truncated !== "boolean") return Promise.resolve(false);
    const extra = document.createElement("div");
    extra.className = "files-editor-conflict-review";
    const excerpt = draft.slice(0, limit).replace(/[\ud800-\udbff]$/, "");
    const note = "Only the start is shown. Overwrite replaces the entire file.";
    block(extra, "Current disk text", current.text, current.truncated, note);
    block(extra, "Your draft to save", excerpt, excerpt.length < draft.length, note);
    const workspace = project ? `project ${project}` : "the default workspace";
    return confirmDialog(`${path} changed on disk in ${workspace}. Replace the current file with this draft?`, {
        title: "Review file replacement", confirmLabel: "Overwrite", confirmClass: "danger", failClosed: true, extra
    });
}
