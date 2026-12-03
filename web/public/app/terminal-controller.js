/*
|--------------------------------------------------------------------------
| System terminal
|--------------------------------------------------------------------------
|
| A real shell on the server, drawn with xterm.js (loaded on first use).
| Output arrives over /api/terminal/:id/stream; keystrokes are batched and
| posted in order to /input; the size follows the dialog. Closing the
| dialog only detaches — the shells keep running and their scrollback is
| replayed when the dialog opens again. Escape goes to the shell (vim,
| less…), not to the dialog; use the ✕ button to close it. A row of key
| buttons (terminal-keys.js) sends what a phone keyboard cannot type.
*/

import { state, touch } from "./store.js";
import { mount } from "./dom.js";
import { createTerminalState, TerminalStatus, TerminalToolbar, terminalSubtitle } from "./terminal-view.js";
import { apiRequest } from "./operator-api.js";
import { installCspStyleBridge } from "./csp-style-bridge.js";
import { openSideStream } from "./side-streams.js";
import { installTouchScroll } from "./terminal-touch.js";
import { applyModifiers, createModifiers, keySequence, TerminalKeys } from "./terminal-keys.js";
import { terminalOptions } from "./terminal-prefs.js";
import { createStyleActions, ensureTerminalFont, fitScreen } from "./terminal-style.js";
import { TerminalStylePanel, TerminalTools } from "./terminal-style-view.js";


const THEME = Object.freeze({
    background: "#0a0e17",
    foreground: "#e9edf7",
    cursor: "#6d9bff",
    cursorAccent: "#0a0e17",
    /* the scrollbar lane's edge was a thin light line down the right side */
    overviewRulerBorder: "#0a0e17",
    selectionBackground: "rgba(109, 155, 255, 0.35)",
    scrollbarSliderBackground: "rgba(148, 163, 184, 0.45)",
    scrollbarSliderHoverBackground: "rgba(148, 163, 184, 0.72)",
    scrollbarSliderActiveBackground: "rgba(148, 163, 184, 0.92)"
});

let loader = async () => {
    const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("../vendor/xterm.module.js"),
        import("../vendor/xterm-addon-fit.module.js")
    ]);
    return { Terminal, FitAddon };
};

/* the attached screen: one at a time, for the active session */
let screen = null;


/* tests replace xterm.js with a fake */
export function setTerminalLoader(next) {
    loader = next;
}


function terminal() {

    if (!state.terminal) state.terminal = createTerminalState();

    return state.terminal;
}


function changed() {
    state.terminalModal?.setSubtitle(terminalSubtitle(terminal()));
    touch("terminal");
}


async function refreshSessions() {

    const target = terminal();
    if (!target.info) {
        target.loading = true;
        changed();
    }

    const result = await apiRequest("/api/terminal");
    target.loading = false;

    if (!result.ok) {
        target.error = result.error;
        target.info = null;
        changed();
        return false;
    }

    const { sessions, ...info } = result.payload;
    target.info = info;
    target.sessions = sessions || [];
    target.error = null;
    changed();

    return true;
}


function detach() {

    if (!screen) return;

    const current = screen;
    screen = null;

    clearTimeout(current.flushTimer);
    clearTimeout(current.resizeTimer);
    current.stream?.close();
    current.observer?.disconnect();
    current.removeTouch?.();
    current.host.removeEventListener("keydown", current.keepEscape);
    try {
        current.term.dispose();
    } catch {
        /* already disposed */
    }
    current.host.replaceChildren();

    terminal().connection = "idle";
}


function sendInput(current) {

    current.flushTimer = null;

    if (!current.pending) return;

    const data = current.pending;
    current.pending = "";

    /* one request at a time keeps the keystrokes in order */
    current.sending = current.sending.then(async () => {
        const result = await apiRequest(`/api/terminal/${encodeURIComponent(current.id)}/input`, { json: { data } });
        if (!result.ok && screen === current) {
            terminal().error = result.error;
            changed();
        }
    });
}


function queueInput(current, data) {

    current.pending += data;

    if (current.pending.length > 4096) {
        clearTimeout(current.flushTimer);
        sendInput(current);
    } else if (!current.flushTimer) {
        current.flushTimer = setTimeout(() => sendInput(current), state.terminalInputFlushMs);
    }
}


function queueResize(current, cols, rows) {

    clearTimeout(current.resizeTimer);
    current.resizeTimer = setTimeout(() => {
        apiRequest(`/api/terminal/${encodeURIComponent(current.id)}/resize`, { json: { cols, rows } });
    }, state.terminalResizeDebounceMs);
}


/* wrap: the columns follow the width; no wrap: a wide screen that scrolls sideways */
function fit(current) {
    fitScreen(current, terminal().style);
}


function connect(current) {

    const target = terminal();

    target.connection = "connecting";
    changed();

    const stream = openSideStream(`/api/terminal/${encodeURIComponent(current.id)}/stream`);
    current.stream = stream;

    stream.onmessage = message => {

        if (screen !== current) return;

        let data;
        try {
            data = JSON.parse(message.data);
        } catch {
            return;
        }

        if (data.type === "snapshot") {
            /* a (re)connect replays the whole scrollback */
            current.term.reset();
            if (data.data) current.term.write(data.data);
            target.connection = data.session?.exited ? "exited" : "connected";
            const session = target.sessions.find(item => item.id === current.id);
            if (session && data.session) Object.assign(session, data.session);
            if (data.session && (data.session.cols !== current.term.cols || data.session.rows !== current.term.rows)) {
                queueResize(current, current.term.cols, current.term.rows);
            }
            changed();
        } else if (data.type === "output") {
            current.term.write(data.data);
        } else if (data.type === "exit") {
            current.term.write(`\r\n\x1b[2m[process exited${data.code !== null ? ` with code ${data.code}` : ""}${data.signal ? `, signal ${data.signal}` : ""}]\x1b[0m\r\n`);
            const session = target.sessions.find(item => item.id === current.id);
            if (session) session.exited = { code: data.code, signal: data.signal, at: data.at };
            target.connection = "exited";
            changed();
        }
    };

    stream.onerror = () => {
        if (screen !== current) return;
        target.connection = stream.readyState === 2 ? "disconnected" : "reconnecting";
        changed();
    };
}


async function attach(id, host) {

    detach();

    const target = terminal();
    let modules;

    try {
        modules = await loader();
    } catch (error) {
        target.error = `The terminal could not be loaded: ${error.message}`;
        changed();
        return null;
    }

    /* xterm measures its cells once: with the chosen font, not its fallback */
    await ensureTerminalFont(target.style);

    if (target.activeId !== id || !state.terminalModal) return null;

    installCspStyleBridge();

    const term = new modules.Terminal({
        cursorBlink: true,
        ...terminalOptions(target.style),
        scrollback: 5000,
        scrollSensitivity: 3,
        fastScrollSensitivity: 6,
        overviewRuler: { width: 16 },
        theme: THEME
    });
    const fitAddon = new modules.FitAddon();
    term.loadAddon(fitAddon);

    const screenEl = document.createElement("div");
    screenEl.className = "terminal-screen";
    host.replaceChildren(screenEl);

    const current = {
        id,
        term,
        fit: fitAddon,
        host,
        screenEl,
        pending: "",
        flushTimer: null,
        resizeTimer: null,
        sending: Promise.resolve(),
        stream: null,
        observer: null,
        removeTouch: null,
        /* Escape belongs to the shell, not to the dialog around it */
        keepEscape: event => {
            if (event.key === "Escape") event.stopPropagation();
        }
    };

    screen = current;

    host.addEventListener("keydown", current.keepEscape);
    term.open(screenEl);
    current.removeTouch = installTouchScroll(screenEl, term);
    fit(current);

    if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
            if (screen === current) fit(current);
        });
    }
    if (typeof document !== "undefined" && document.fonts && document.fonts.ready) {
        void document.fonts.ready.then(() => {
            if (screen === current) fit(current);
        });
    }

    term.onData(data => {
        /* a sticky Ctrl/Alt from the key row modifies the next typed key, once */
        const modified = applyModifiers(data, target.modifiers);
        if (modified !== null) {
            target.modifiers = createModifiers();
            changed();
        }
        queueInput(current, modified ?? data);
    });
    term.onResize(({ cols, rows }) => queueResize(current, cols, rows));

    if (typeof ResizeObserver === "function") {
        current.observer = new ResizeObserver(() => fit(current));
        current.observer.observe(screenEl);
    }

    connect(current);
    term.focus();

    return current;
}


function actionsFor(host) {

    return {

        ...createStyleActions({ terminal, changed, screen: () => screen, modal: () => state.terminalModal }),

        sendKey(key) {
            if (!screen) return;
            const sequence = keySequence(key, { applicationCursor: Boolean(screen.term.modes?.applicationCursorKeysMode) });
            const data = applyModifiers(sequence, terminal().modifiers) ?? sequence;
            terminal().modifiers = createModifiers();
            changed();
            queueInput(screen, data);
        },

        toggleModifier(name) {
            const target = terminal();
            target.modifiers = { ...(target.modifiers || createModifiers()), [name]: !target.modifiers?.[name] };
            changed();
        },

        async activate(id) {
            const target = terminal();
            if (target.activeId === id && screen && screen.id === id) return;
            target.activeId = id;
            target.error = null;
            changed();
            await attach(id, host);
        },

        async create() {
            const target = terminal();
            target.busy = true;
            changed();
            const size = screen ? { cols: screen.term.cols, rows: screen.term.rows } : { cols: 100, rows: 30 };
            /* a new shell starts in the visible project's files */
            const result = await apiRequest("/api/terminal", { json: state.currentProjectId ? { ...size, projectId: state.currentProjectId } : size });
            target.busy = false;
            if (!result.ok) {
                target.error = result.error;
                changed();
                return null;
            }
            target.sessions = [...target.sessions, result.payload.session];
            await this.activate(result.payload.session.id);
            return result.payload.session;
        },

        async kill(id) {
            const target = terminal();
            const result = await apiRequest(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE" });
            if (!result.ok && result.status !== 404) {
                target.error = result.error;
                changed();
                return;
            }
            target.sessions = target.sessions.filter(item => item.id !== id);
            if (target.activeId === id) {
                detach();
                target.activeId = null;
                const next = target.sessions.find(item => !item.exited) || target.sessions[0];
                if (next) await this.activate(next.id);
            }
            changed();
        }
    };
}


export async function openTerminal() {

    if (state.terminalModal && state.terminalModal.isOpen()) return state.terminalModal;

    state.terminalModal = null;

    const target = terminal();
    const container = document.createElement("div");
    const toolbar = document.createElement("div");
    const host = document.createElement("div");
    const keys = document.createElement("div");
    const stylePanel = document.createElement("div");

    container.className = "terminal-workspace";
    host.className = "terminal-host";
    stylePanel.className = "terminal-style-host";
    container.append(toolbar, host, keys, stylePanel);

    const actions = actionsFor(host);
    let disposeToolbar = () => {};
    let disposeStatus = () => {};
    let disposeKeys = () => {};
    let disposeTools = () => {};

    const handle = Modal.open({
        title: "Terminal",
        subtitle: terminalSubtitle(target),
        size: "large",
        className: "terminal-modal",
        onClose: () => {
            disposeToolbar();
            disposeStatus();
            disposeKeys();
            disposeTools();
            detach();
            target.stylePanel = false;
            target.fullscreen = false;
            state.terminalModal = null;
        }
    });

    state.terminalModal = handle;
    handle.setBody(container);

    const titleSlot = handle.element.querySelector(".modal-head .modal-title");
    if (titleSlot) {
        const statusHost = document.createElement("div");
        statusHost.className = "terminal-head-status";
        titleSlot.append(statusHost);
        disposeStatus = mount(statusHost, () => TerminalStatus({ terminal: state.terminal }), ["terminal"]);
    }

    /* Aa, Wrap and Full screen sit in the head, beside the close button */
    const head = handle.element.querySelector(".modal-head");
    if (head) {
        const toolsHost = document.createElement("div");
        toolsHost.className = "terminal-tools-host";
        head.insertBefore(toolsHost, head.querySelector(".modal-close") || null);
        const disposeButtons = mount(toolsHost, () => TerminalTools({ terminal: state.terminal, actions }), ["terminal"]);
        const disposePanel = mount(stylePanel, () => TerminalStylePanel({ terminal: state.terminal, actions }), ["terminal"]);
        disposeTools = () => { disposeButtons(); disposePanel(); };
    }

    disposeToolbar = mount(toolbar, () => TerminalToolbar({ terminal: state.terminal, actions }), ["terminal"]);
    disposeKeys = mount(keys, () => TerminalKeys({ terminal: state.terminal, actions }), ["terminal"]);

    if (!(await refreshSessions()) || state.terminalModal !== handle) return handle;

    /* a shell of the project on screen (it opened in that project's files);
       another project's shell stays one tab away */
    const here = session => !session.exited && (session.project_id || null) === (state.currentProjectId || null);
    const live = target.sessions.find(session => session.id === target.activeId && here(session)) ||
        target.sessions.find(here);

    if (live) await actions.activate(live.id);
    else await actions.create();

    return handle;
}


/* an xterm.js screen in the console's look, for other views (Processes) */
export async function createScreen(options = {}) {

    const modules = await loader();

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


export const terminalInternals = { actionsFor, detach, refreshSessions, current: () => screen };
