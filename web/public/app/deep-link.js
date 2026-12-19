/*
|--------------------------------------------------------------------------
| Console deep links from the home page (review #21)
|--------------------------------------------------------------------------
|
| The home page's quick actions open the console at the thing they name:
|
|   /console?open=new-task      the task box, focused
|   /console?open=new-project   the New project dialog
|   /console?open=terminal      the terminal
|   /console?open=files         the authenticated file manager
|   /console?open=project-text  a small text file in a named project
|   /console?open=project-folder a verified folder in a named project
|   /console?open=project-changes a read-only snapshot view of a named project
|   /console?open=project-terminal an exact project Terminal without starting one
|   /console?open=llm-settings  the LLM settings (Home's "Connect a model")
|
| Each does what the console's own button does. The parameter is removed
| from the address once acted on (replaceState), so a reload or Back does
| not open the dialog again; any other parameter (project=…) stays.
|--------------------------------------------------------------------------
*/

import { el } from "./console-core.js";


function editorTarget(params) {
    if (params.getAll("open").length !== 1 || params.getAll("project").length !== 1 || params.getAll("file").length !== 1) return null;
    const projectId = params.get("project");
    const path = params.get("file");
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(projectId) || !path || path.length > 1024 || /[\\\x00-\x1f\x7f]/.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..") || !/\.(txt|md|json|csv|log)$/i.test(path)) return null;
    return { projectId, path };
}

async function openLinkedText(params) {
    const target = editorTarget(params);
    try {
        if (target) {
            const { openFileIn } = await import("./files-controller.js");
            // openFileIn binds the editor and its later writes to this exact project.
            if (await openFileIn(target.projectId, target.path)) return;
        }
    } catch { /* the toast is deliberately generic and does not echo file paths */ }
    const { notify } = await import("../ui/notify.js");
    notify("Couldn’t open the requested text file in this project.");
}

function folderTarget(params) {
    if (["open", "project", "folder"].some(key => params.getAll(key).length !== 1)) return null;
    const projectId = params.get("project");
    const folder = params.get("folder");
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(projectId) || !folder || folder.length > 1024 ||
        /[\\\x00-\x1f\x7f]/.test(folder) || (folder !== "." && folder.split("/").some(part => !part || part === "." || part === ".."))) return null;
    return { projectId, folder };
}

async function openLinkedFolder(params) {
    const target = folderTarget(params);
    try {
        if (target) {
            const { openFolderIn } = await import("./files-controller.js");
            if (await openFolderIn(target.projectId, target.folder)) return;
        }
    } catch { /* the generic message does not echo a project path */ }
    const { notify } = await import("../ui/notify.js");
    notify("Couldn’t open the requested folder in this project. No other folder was opened.");
}

async function openLinkedChanges(params) {
    try {
        if (params.getAll("open").length === 1 && params.getAll("project").length === 1) {
            const { openProjectChangesPreview } = await import("./project-changes-preview.js");
            if (openProjectChangesPreview(params.get("project"))) return;
        }
    } catch { /* the message does not substitute the remembered project */ }
    const { notify } = await import("../ui/notify.js");
    notify("Couldn’t open task changes without one valid project.");
}

async function openLinkedTerminal(params) {
    try {
        const { openProjectTerminalHandoff } = await import("./project-terminal-handoff.js");
        if (openProjectTerminalHandoff(params)) return;
    } catch { /* invalid handoffs must not open the ordinary Console terminal */ }
    const { notify } = await import("../ui/notify.js");
    notify("Couldn’t open Terminal without one valid project and workflow.");
}

export const DEEP_LINKS = Object.freeze({
    "new-task": () => el("task")?.focus(),
    "new-project": () => el("newProjectButton")?.click(),
    terminal: () => el("terminalButton")?.click(),
    files: () => el("filesButton")?.click(),
    "project-text": params => { void openLinkedText(params); },
    "project-folder": params => { void openLinkedFolder(params); },
    "project-changes": params => { void openLinkedChanges(params); },
    "project-terminal": params => { void openLinkedTerminal(params); },
    "llm-settings": () => el("llmSettingsButton")?.click()
});


export function deepLinkOf(search) {

    const name = new URLSearchParams(search || "").get("open");

    return name && Object.hasOwn(DEEP_LINKS, name) ? name : null;
}


export function applyDeepLink(location = globalThis.location, history = globalThis.history) {

    const search = location?.search || "";

    if (!new URLSearchParams(search).has("open")) return null;

    const name = deepLinkOf(search);
    const params = new URLSearchParams(search);
    const original = new URLSearchParams(params);
    params.delete("open");
    if (name === "project-text") params.delete("file");
    if (name === "project-folder") params.delete("folder");
    if (name === "project-terminal") params.delete("workflow");
    const rest = params.toString();

    try {
        history?.replaceState?.(history.state ?? null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash || ""}`);
    } catch {
        /* a sandboxed frame may refuse it; the action still runs */
    }

    if (name) DEEP_LINKS[name](original);

    return name;
}
