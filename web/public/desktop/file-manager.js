import { projectFiles } from "./files.js";
import { appStoragePane } from "./file-manager-app-data.js";

function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export const fileManagerApp = Object.freeze({ id: "built-in:files", title: "File Manager", preferredHeight: 645 });

export function fileManagerPane(parent, projectsReady, openNotes) {
    const pane = add(parent, "section");
    pane.className = "os-file-manager";
    add(pane, "p", "Browse and preview project files. Open the exact folder in Console to upload or make changes.");
    const label = add(pane, "label", "Project");
    const select = add(label, "select");
    select.setAttribute("aria-label", "File Manager project");
    select.append(new Option("Choose a project", ""));
    select.disabled = true;
    const status = add(pane, "p", "Loading projects…");
    status.setAttribute("role", "status");
    const browser = add(pane, "div");
    const appStorage = appStoragePane(pane, openNotes);
    const boundary = add(pane, "details");
    add(boundary, "summary", "Files outside a project");
    add(boundary, "p", "The web Desktop cannot open local system folders or private data from other apps. Open the separate Owner File Manager from your Linux Applications menu if you registered it, or from your private local checkout. It does not use this web session.");
    let closed = false;
    let selected = null;
    let ids = new Set();
    projectsReady.then(projects => {
        if (closed) return;
        // Options contain IDs from the existing authorized project list only.
        ids = new Set(projects.map(project => project.projectId));
        select.append(...projects.map(project => new Option(project.title, project.projectId)));
        select.disabled = !ids.size;
        status.textContent = ids.size ? "Choose a project to open its root folder." : "No projects are available for this session.";
    });
    select.onchange = () => {
        selected?.dispose();
        selected = null;
        browser.replaceChildren();
        status.hidden = false;
        status.textContent = "Choose a project to open its root folder.";
        if (closed || !ids.has(select.value)) return;
        try {
            selected = projectFiles(browser, select.value, { standalone: true });
            status.hidden = true;
        } catch {
            status.textContent = "This project's files cannot be opened. No other project was opened.";
        }
    };
    return {
        hide() { selected?.hide(); appStorage.clear(); },
        dispose() { closed = true; selected?.dispose(); appStorage.dispose(); }
    };
}
