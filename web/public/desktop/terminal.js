import { mountTerminal } from "../app/terminal-mount.js";

function make(root, type, label) {
    const node = document.createElement(type);
    if (label) node.textContent = label;
    root.append(node);
    return node;
}

export function terminalPane(pane, projectsReady) {
    const area = make(pane, "section");
    area.className = "os-terminal";
    const controls = make(area, "div");
    controls.className = "os-terminal-controls";
    const label = make(controls, "label", "Project");
    label.hidden = true;
    const select = make(label, "select");
    select.setAttribute("aria-label", "Terminal project");
    select.append(new Option("Choose project", ""));
    const refresh = make(controls, "button", "Refresh sessions");
    refresh.type = "button";
    const toolsHost = make(controls, "div");
    toolsHost.className = "terminal-tools-host";
    const hint = make(area, "p");
    hint.className = "os-terminal-hint";
    hint.hidden = true;
    const statusHost = make(area, "div");
    statusHost.setAttribute("role", "status");
    const workspace = make(area, "div");
    let disposed = false;
    let projects = null;
    let current;
    function update(target) {
        current = target;
        label.hidden = !target.info || !projects?.length;
        hint.hidden = !target.info || projects === null;
        hint.textContent = projects?.length ? "Open a session or choose New terminal. Closing the window leaves it running. Use Stop terminal to end it."
            : "No projects are available for Terminal.";
        select.disabled = target.loading || target.busy;
        refresh.disabled = target.loading || target.busy;
        toolsHost.hidden = target.activeId === null;
    }
    const terminal = mountTerminal(workspace, { projectOnly: true, statusHost, toolsHost,
        projectId: () => projects?.some(project => project.projectId === select.value) ? select.value : null,
        onChange: update
    });
    select.onchange = () => terminal.projectChanged();
    refresh.onclick = () => terminal.refreshSessions();
    projectsReady.then(list => {
        if (disposed) return;
        projects = list;
        select.append(...list.map(project => new Option(project.title, project.projectId)));
        update(current);
    });
    return {
        show: () => terminal.show(),
        hide: () => terminal.hide(),
        dispose() { disposed = true; terminal.dispose(); }
    };
}
