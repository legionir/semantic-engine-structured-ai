/* One detachable client of the existing admin Terminal API. No separate shell or transport. */
import { h, render } from "./dom.js";
import { createTerminalState, TerminalStatus, TerminalToolbar } from "./terminal-view.js";
import { apiRequest } from "./operator-api.js";
import { installCspStyleBridge } from "./csp-style-bridge.js";
import { openSideStream } from "./side-streams.js";
import { installTouchScroll } from "./terminal-touch.js";
import { applyModifiers, createModifiers, keySequence, TerminalKeys } from "./terminal-keys.js";
import { TERMINAL_THEME as THEME, terminalOptions } from "./terminal-prefs.js";
import { createStyleActions, ensureTerminalFont, fitScreen } from "./terminal-style.js";
import { TerminalStylePanel, TerminalTools } from "./terminal-style-view.js";
import { loadTerminal } from "./terminal-loader.js";

export function mountTerminal(container, {
    target = createTerminalState(), projectId = () => null, projectOnly = false, exactProjectListing = false, modal = null,
    statusHost, toolsHost, onChange, inputFlushMs = 8, resizeDebounceMs = 120
} = {}) {
    let screen = null;
    let attachment = 0;
    let scope = 0;
    let visible = false;
    let disposed = false;
    let loading = null;
    let sessions = [];
    const terminal = () => target;
    Object.assign(target, { info: null, sessions: [], error: null, loading: false, busy: false, canStart: false });
    const toolbar = document.createElement("div");
    const host = document.createElement("div");
    const keys = document.createElement("div");
    const stylePanel = document.createElement("div");
    container.classList.add("terminal-workspace");
    host.className = "terminal-host";
    stylePanel.className = "terminal-style-host";
    container.append(toolbar, host, keys, stylePanel);

    function changed() {
        if (disposed) return;
        if (projectOnly) host.hidden = target.activeId === null;
        if (exactProjectListing) keys.hidden = target.activeId === null;
        render(h(TerminalToolbar, { terminal: target, actions, projectOnly }), toolbar);
        render(h(TerminalKeys, { terminal: target, actions }), keys);
        if (statusHost) render(h(TerminalStatus, { terminal: target, projectOnly }), statusHost);
        if (toolsHost) render(h(TerminalTools, { terminal: target, actions, fullscreen: Boolean(modal) }), toolsHost);
        render(h(TerminalStylePanel, { terminal: target, actions }), stylePanel);
        onChange?.(target);
    }

    function publishSessions() {
        const project = projectId();
        target.canStart = !projectOnly || Boolean(project);
        target.sessions = projectOnly ? sessions.filter(session => project && session.project_id === project) : sessions;
        target.atLimit = !!target.info && (target.info.capacityReached === true || sessions.filter(session => !session.exited).length >= target.info.max_sessions);
        if (target.activeId !== null && !target.sessions.some(session => session.id === target.activeId)) {
            detach();
            target.activeId = null;
        }
        changed();
    }

    async function refreshSessions({ keepError = false } = {}) {
        if (!visible || target.busy) return false;
        const project = projectId();
        if (exactProjectListing && !project) return false;
        loading?.abort();
        const request = new AbortController();
        loading = request;
        target.loading = true;
        changed();
        const endpoint = exactProjectListing ? `/api/terminal?${new URLSearchParams({ projectId: project })}` : "/api/terminal";
        const result = await apiRequest(endpoint, {
            cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
        });
        if (loading !== request) return false;
        loading = null;
        target.loading = false;
        const exact = !exactProjectListing || (result.payload?.project_id === project && Array.isArray(result.payload.sessions) &&
            result.payload.sessions.every(item => item?.project_id === project));
        if (!result.ok || !exact) {
            sessions = [];
            target.info = null;
            target.error = result.error || "Terminal is unavailable for this project.";
        } else {
            const { sessions: listed, ...info } = result.payload;
            target.info = info;
            sessions = listed || [];
            if (!keepError) target.error = null;
        }
        publishSessions();
        return result.ok && exact;
    }

    function detach() {

        attachment++;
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

        if (!current.pending || screen !== current) return;

        const data = current.pending;
        current.pending = "";

        /* one request at a time keeps the keystrokes in order */
        current.sending = current.sending.then(async () => {
            if (screen !== current) return;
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
            current.flushTimer = setTimeout(() => sendInput(current), inputFlushMs);
        }
    }

    function queueResize(current, cols, rows) {

        clearTimeout(current.resizeTimer);
        current.resizeTimer = setTimeout(() => {
            if (screen === current) apiRequest(`/api/terminal/${encodeURIComponent(current.id)}/resize`, { json: { cols, rows } });
        }, resizeDebounceMs);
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
                publishSessions();
            } else if (data.type === "output") {
                current.term.write(data.data);
            } else if (data.type === "exit") {
                current.term.write(`\r\n\x1b[2m[process exited${data.code !== null ? ` with code ${data.code}` : ""}${data.signal ? `, signal ${data.signal}` : ""}]\x1b[0m\r\n`);
                const session = target.sessions.find(item => item.id === current.id);
                if (session) session.exited = { code: data.code, signal: data.signal, at: data.at };
                target.connection = "exited";
                publishSessions();
            }
        };

        stream.onerror = () => {
            if (screen !== current) return;
            target.connection = stream.readyState === 2 ? "disconnected" : "reconnecting";
            changed();
        };
    }

    async function attach(id, { focus = false } = {}) {

        detach();
        const ticket = ++attachment;
        const isCurrent = () => visible && ticket === attachment && target.activeId === id;
        let modules;

        try {
            modules = await loadTerminal();
        } catch (error) {
            if (isCurrent()) {
                target.error = `The terminal could not be loaded: ${error.message}`;
                changed();
            }
            return null;
        }

        /* xterm measures its cells once: with the chosen font, not its fallback */
        await ensureTerminalFont(target.style);

        if (!isCurrent()) return null;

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
            if (screen !== current || target.connection !== "connected") return;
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
        if (focus) term.focus();

        return current;
    }

    function actionsFor() {

        return {

            ...createStyleActions({ terminal, changed, screen: () => screen, modal: () => modal }),

            sendKey(key) {
                if (!screen || target.connection !== "connected") return;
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

            async activate(id, focus = true) {
                if (!visible || !target.info || target.loading || !target.sessions.some(session => session.id === id)) return;
                if (target.activeId === id && screen?.id === id) {
                    if (focus) screen.term.focus();
                    return;
                }
                target.activeId = id;
                target.error = null;
                changed();
                await attach(id, { focus });
            },

            async create() {
                const project = projectId();
                if (!visible || !target.info || target.loading || target.busy || target.atLimit || (projectOnly && !project)) return null;
                const intent = scope;
                target.busy = true;
                changed();
                const size = screen ? { cols: screen.term.cols, rows: screen.term.rows } : { cols: 100, rows: 30 };
                const result = await apiRequest("/api/terminal", { json: project ? { ...size, projectId: project } : size });
                target.busy = false;
                if (disposed) return null;
                if (!result.ok) {
                    if (scope === intent) target.error = result.error;
                    if (result.status === 409 && projectOnly && visible) void refreshSessions({ keepError: true });
                    changed();
                    return null;
                }
                const session = result.payload.session;
                sessions = [...sessions.filter(item => item.id !== session.id), session];
                publishSessions();
                if (visible && scope === intent) await actions.activate(session.id);
                return session;
            },

            async kill(id) {
                if (!visible || !target.info || target.loading || target.busy || !target.sessions.some(session => session.id === id)) return;
                target.busy = true;
                changed();
                const result = await apiRequest(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE" });
                target.busy = false;
                if (disposed) return;
                if (!result.ok && result.status !== 404) {
                    target.error = result.error;
                    changed();
                    return;
                }
                const wasActive = target.activeId === id;
                sessions = sessions.filter(item => item.id !== id);
                publishSessions();
                if (wasActive) {
                    const next = target.sessions.find(item => !item.exited) || target.sessions[0];
                    if (next) await actions.activate(next.id);
                }
                if (exactProjectListing && visible) void refreshSessions();
            }
        };
    }

    const actions = actionsFor();
    changed();
    return {
        actions,
        refreshSessions,
        async show({ resume = true } = {}) {
            if (visible || disposed) return false;
            visible = true;
            const intent = scope;
            if (!(await refreshSessions())) return false;
            if (resume && scope === intent && target.activeId) await actions.activate(target.activeId, false);
            return visible && !disposed;
        },
        hide() {
            if (!visible) return;
            visible = false;
            scope++;
            loading?.abort();
            loading = null;
            target.loading = false;
            target.modifiers = createModifiers();
            target.stylePanel = false;
            detach();
            changed();
        },
        projectChanged() {
            scope++;
            detach();
            target.activeId = null;
            target.error = null;
            target.modifiers = createModifiers();
            publishSessions();
            void refreshSessions();
        },
        dispose() {
            this.hide();
            disposed = true;
            for (const slot of [toolbar, keys, stylePanel, statusHost, toolsHost]) if (slot) render(null, slot);
            host.remove();
        }
    };
}
