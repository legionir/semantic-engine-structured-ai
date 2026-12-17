/* Console modal wrapper for the shared Terminal mount. */
import { state } from "./store.js";
import { createTerminalState, terminalSubtitle } from "./terminal-view.js";
import { installCspStyleBridge } from "./csp-style-bridge.js";
import { TERMINAL_THEME as THEME, terminalOptions } from "./terminal-prefs.js";
import { ensureTerminalFont } from "./terminal-style.js";
import { hugViewport } from "../ui/viewport.js";
import { mountTerminal } from "./terminal-mount.js";
import { loadTerminal } from "./terminal-loader.js";

export { setTerminalLoader } from "./terminal-loader.js";

function terminal() {
    if (!state.terminal) state.terminal = createTerminalState();
    return state.terminal;
}

export async function openTerminal() {
    if (state.terminalModal && state.terminalModal.isOpen()) return state.terminalModal;

    const target = terminal();
    const container = document.createElement("div");
    let mounted;
    let disposeViewport;
    const handle = Modal.open({
        title: "Terminal",
        subtitle: terminalSubtitle(target),
        size: "large",
        className: "terminal-modal",
        onClose: () => {
            mounted?.dispose();
            disposeViewport?.();
            target.stylePanel = false;
            target.fullscreen = false;
            state.terminalModal = null;
        }
    });

    state.terminalModal = handle;
    handle.setBody(container);
    disposeViewport = hugViewport(container);
    const head = handle.element.querySelector(".modal-head");
    const title = head?.querySelector(".modal-title");
    const statusHost = document.createElement("div");
    statusHost.className = "terminal-head-status";
    title?.append(statusHost);
    const toolsHost = document.createElement("div");
    toolsHost.className = "terminal-tools-host";
    head?.insertBefore(toolsHost, head.querySelector(".modal-close") || null);
    mounted = mountTerminal(container, {
        target, modal: handle, statusHost, toolsHost,
        projectId: () => state.currentProjectId,
        inputFlushMs: state.terminalInputFlushMs,
        resizeDebounceMs: state.terminalResizeDebounceMs,
        onChange: current => handle.setSubtitle(terminalSubtitle(current))
    });

    if (!(await mounted.show({ resume: false })) || state.terminalModal !== handle) return handle;

    // Keep the existing Console action: prefer a live shell for this project.
    const here = session => !session.exited && (session.project_id || null) === (state.currentProjectId || null);
    const live = target.sessions.find(session => session.id === target.activeId && here(session)) || target.sessions.find(here);
    if (live) await mounted.actions.activate(live.id);
    else await mounted.actions.create();

    return handle;
}

/* an xterm.js screen in the console's look, for other views (Processes) */
export async function createScreen(options = {}) {

    const modules = await loadTerminal();

    installCspStyleBridge();

    /* the operator's terminal font and size (terminal-prefs.js) */
    const style = terminal().style;
    await ensureTerminalFont(style);

    const term = new modules.Terminal({
        cursorBlink: false,
        ...terminalOptions(style),
        scrollback: 5000,
        scrollSensitivity: 3,
        fastScrollSensitivity: 6,
        overviewRuler: { width: 16 },
        theme: THEME,
        ...options
    });
    const fit = new modules.FitAddon();
    term.loadAddon(fit);

    return { term, fit };
}
