import { openDialog } from "./dialog.js";
import { mountTerminal } from "./terminal-mount.js";
import { projectTerminalTarget } from "./project-terminal-intents.js";

// This is a separate view, not the normal Console click that auto-starts or
// attaches. It never reads the remembered project or populates shell input.
export function openProjectTerminalHandoff(params) {
    const selection = projectTerminalTarget(params);
    if (!selection) return false;
    const { projectId, workflow } = selection;
    const body = document.createElement("section");
    body.className = "project-terminal-body";
    const note = document.createElement("p");
    note.textContent = `Project: ${projectId}. Choose an existing session or New terminal. This link does not open a shell or run a command.`;
    const statusHost = document.createElement("div");
    statusHost.setAttribute("role", "status");
    const toolsHost = document.createElement("div");
    toolsHost.className = "terminal-tools-host";
    const workspace = document.createElement("div");
    body.append(note, statusHost, toolsHost, workspace);
    let terminal;
    openDialog({ title: `${workflow}: Project Terminal`, size: "large", className: "terminal-modal project-terminal-handoff", body,
        onClose() { terminal?.dispose(); } });
    terminal = mountTerminal(workspace, { projectOnly: true, exactProjectListing: true, projectId: () => projectId, statusHost, toolsHost,
        onChange: target => { toolsHost.hidden = target.activeId === null; } });
    void terminal.show({ resume: false });
    return true;
}
