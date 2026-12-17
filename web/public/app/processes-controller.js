/*
|--------------------------------------------------------------------------
| Processes
|--------------------------------------------------------------------------
|
| Watch and steer the programs the agent started in the background. The
| list refreshes every few seconds while the dialog is open. The chosen
| process's output streams from /api/system/processes/:id/stream into an
| xterm.js screen (the buffered output first, then each chunk, then its
| exit); stderr of a pipe process is drawn red. A line typed below is
| sent with the Enter the process expects; a PTY process also takes
| keystrokes typed straight into the screen. Ctrl+C sends SIGINT, Kill a
| SIGTERM the server turns into SIGKILL after a grace period.
|--------------------------------------------------------------------------
*/

import { state, touch } from "./store.js";
import { mount } from "./dom.js";
import { apiRequest, confirmDialog } from "./operator-api.js";
import { openSideStream } from "./side-streams.js";
import { createScreen } from "./terminal-controller.js";
import { installTouchScroll } from "./terminal-touch.js";
import { createProcessesState, ProcessHead, ProcessInput, ProcessList } from "./processes-view.js";


let screen = null;
let polling = null;


function view() {

    if (!state.processes) state.processes = createProcessesState();

    return state.processes;
}


function changed() {
    touch("processes");
}


function phone() {
    try {
        return typeof matchMedia === "function" && matchMedia("(max-width: 639.98px)").matches;
    } catch {
        return false;
    }
}


function activeItem() {
    const target = view();
    return target.list?.find(item => item.id === target.activeId) || null;
}


export async function refreshProcesses(owner = polling) {

    const target = view();
    const revision = owner ? ++owner.revision : 0;
    const result = await apiRequest("/api/system/processes", { signal: owner?.controller.signal });
    if (owner && (owner !== polling || revision !== owner.revision)) return false;

    if (result.ok) {
        target.list = result.payload.processes || [];
        target.error = null;
    } else {
        target.error = result.error;
    }

    changed();

    return result.ok;
}


function detach() {

    if (!screen) return;

    const current = screen;
    screen = null;

    clearTimeout(current.flushTimer);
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

    view().connection = "idle";
}


function fit(current) {
    try {
        current.fit.fit();
    } catch {
        /* hidden or not laid out yet */
    }
}


/* one request at a time keeps the input in order */
function post(current, json) {

    current.sending = current.sending.then(async () => {
        const result = await apiRequest(`/api/system/processes/${encodeURIComponent(current.id)}/input`, { json });
        if (!result.ok && screen === current) {
            view().error = result.error;
            changed();
        }
        return result;
    });

    return current.sending;
}


function queueKeys(current, data) {

    current.pending += data;

    if (!current.flushTimer) {
        current.flushTimer = setTimeout(() => {
            current.flushTimer = null;
            const keys = current.pending;
            current.pending = "";
            if (keys) void post(current, { data: keys });
        }, state.terminalInputFlushMs);
    }
}


function paint(current, stream, text) {

    /* a pipe's stderr in red; a PTY has one stream and its own colours */
    current.term.write(stream === "stderr" && !current.interactive ? `\x1b[31m${text}\x1b[0m` : text);
}


function updateItem(id, patch) {

    const item = view().list?.find(entry => entry.id === id);

    if (item && patch) Object.assign(item, patch);
}


function connect(current) {

    const target = view();
    const stream = openSideStream(`/api/system/processes/${encodeURIComponent(current.id)}/stream`);

    current.stream = stream;
    target.connection = "connecting";
    changed();

    stream.onmessage = message => {

        if (screen !== current) return;

        let data;
        try {
            data = JSON.parse(message.data);
        } catch {
            return;
        }

        if (data.type === "snapshot") {
            current.term.reset();
            current.interactive = data.process?.interactive === true;
            /* a pipe's lines end in \n alone; the screen needs \r\n */
            current.term.options.convertEol = !current.interactive;
            for (const chunk of data.chunks || []) paint(current, chunk.stream, chunk.text);
            updateItem(current.id, data.process);
            target.connection = data.process?.status === "running" ? "connected" : "ended";
            changed();
        } else if (data.type === "output") {
            paint(current, data.stream, data.data || "");
        } else if (data.type === "exit") {
            const item = data.process || {};
            current.term.write(`\r\n\x1b[2m[process ${item.signal ? `killed by ${item.signal}` : `exited with code ${item.exit_code ?? "?"}`}]\x1b[0m\r\n`);
            updateItem(current.id, data.process);
            target.connection = "ended";
            stream.close();
            changed();
        }
    };

    stream.onerror = () => {
        if (screen !== current || target.connection === "ended") return;
        target.connection = stream.readyState === 2 ? "disconnected" : "reconnecting";
        changed();
    };
}


async function attach(id, host) {

    detach();

    let made;

    try {
        made = await createScreen();
    } catch (error) {
        view().error = `The output view could not be loaded: ${error.message}`;
        changed();
        return null;
    }

    if (view().activeId !== id || !state.processesModal) {
        made.term.dispose();
        return null;
    }

    const screenEl = document.createElement("div");
    screenEl.className = "terminal-screen";
    host.replaceChildren(screenEl);

    const current = {
        id,
        host,
        term: made.term,
        fit: made.fit,
        interactive: activeItem()?.interactive === true,
        pending: "",
        flushTimer: null,
        sending: Promise.resolve(),
        stream: null,
        observer: null,
        removeTouch: null,
        keepEscape: event => {
            if (event.key === "Escape") event.stopPropagation();
        }
    };

    screen = current;

    host.addEventListener("keydown", current.keepEscape);
    current.term.open(screenEl);
    current.removeTouch = installTouchScroll(screenEl, current.term);
    fit(current);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => screen === current && fit(current));
    if (typeof ResizeObserver === "function") {
        current.observer = new ResizeObserver(() => fit(current));
        current.observer.observe(screenEl);
    }

    /* keystrokes reach a PTY program only; a pipe one reads whole lines from the input below */
    current.term.onData(data => {
        if (current.interactive && activeItem()?.status === "running") queueKeys(current, data);
    });

    connect(current);

    return current;
}


function actionsFor(layout, host) {

    const actions = {

        async select(id) {
            const target = view();
            if (target.activeId === id && (id === null || screen?.id === id)) return;
            target.activeId = id;
            target.draft = "";
            layout.classList.toggle("has-active", Boolean(id));
            changed();
            if (id) await attach(id, host);
            else detach();
        },

        draft(value) {
            view().draft = value;
        },

        async send(id) {
            const target = view();
            const text = target.draft;
            if (!screen || screen.id !== id) return;
            target.draft = "";
            changed();
            /* a pipe does not echo what it reads: show the line that was sent */
            if (!screen.interactive) screen.term.write(`\x1b[2m› ${text}\x1b[0m\r\n`);
            await post(screen, { data: text, line: true });
        },

        async interrupt(id) {
            await actions.signal(id, "SIGINT");
        },

        async kill(item) {
            const ok = await confirmDialog(
                `Stop ${item.id} (${item.command})? It gets SIGTERM, then SIGKILL if it is still running a moment later.`,
                { title: "Kill process", confirmLabel: "Kill", confirmClass: "danger" }
            );
            if (ok) await actions.signal(item.id, "SIGTERM");
        },

        async signal(id, name) {
            const target = view();
            target.pending.add(id);
            changed();
            const result = await apiRequest(`/api/system/processes/${encodeURIComponent(id)}/signal`, { json: { signal: name } });
            target.pending.delete(id);
            if (!result.ok) target.error = result.error;
            await refreshProcesses();
        }
    };

    return actions;
}


/* opens the dialog; with an id, on that process */
export async function openProcesses(id = null) {

    if (state.processesModal?.isOpen()) {
        if (id) await state.processesModal.actions.select(id);
        return state.processesModal;
    }

    const target = view();
    const layout = document.createElement("div");
    const list = document.createElement("aside");
    const detail = document.createElement("section");
    const head = document.createElement("div");
    const host = document.createElement("div");
    const input = document.createElement("div");

    layout.className = "processes-layout";
    list.className = "processes-list";
    list.setAttribute("aria-label", "Background processes");
    detail.className = "process-detail";
    host.className = "process-output terminal-host";
    detail.append(head, host, input);
    layout.append(list, detail);

    const actions = actionsFor(layout, host);
    const owner = { revision: 0, controller: new AbortController(), timer: null };
    const disposers = [];

    const handle = Modal.open({
        title: "Processes",
        subtitle: "Programs the agent started in the background",
        size: "large",
        className: "processes-modal",
        onClose: () => {
            if (polling === owner) polling = null;
            owner.controller.abort();
            clearTimeout(owner.timer);
            disposers.forEach(dispose => dispose());
            detach();
            target.activeId = null;
            state.processesModal = null;
        }
    });

    handle.actions = actions;
    state.processesModal = handle;
    handle.setBody(layout);

    disposers.push(
        mount(list, () => ProcessList({ view: view(), actions }), ["processes"]),
        mount(head, () => ProcessHead({ view: view(), actions }), ["processes"]),
        mount(input, () => ProcessInput({ view: view(), actions }), ["processes"])
    );

    polling = owner;
    const poll = async () => {
        await refreshProcesses(owner);
        if (polling === owner) owner.timer = setTimeout(poll, state.processesRefreshMs || 3000);
    };
    await poll();

    if (state.processesModal !== handle) return handle;

    const first = target.list?.find(item => item.status === "running");
    const chosen = id || (!phone() && first ? first.id : null);

    if (chosen) await actions.select(chosen);

    return handle;
}


export const processesInternals = { current: () => screen, detach, refreshProcesses };
