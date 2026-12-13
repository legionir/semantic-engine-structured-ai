/*
|--------------------------------------------------------------------------
| Logs
|--------------------------------------------------------------------------
|
| Opens the application log in a modal and keeps it live over
| /api/logs/stream while it is open. The header's Logs button carries a
| badge with the errors recorded since the operator last looked (checked
| every 20 s while the page is visible). Errors of the console itself
| (uncaught exceptions, rejected promises) are reported to the same log.
*/

import { state, touch } from "./store.js";
import { bind, mountInModal } from "./dom.js";
import { el } from "./console-core.js";
import { createLogsState, LogsBody, logsSubtitle } from "./logs-view.js";
import { apiRequest, query } from "./operator-api.js";
import { showToast } from "../ui/toast.js";
import { openSideStream } from "./side-streams.js";


let stream = null;
let badgeTimer = null;
let badgeDisabled = false;
/* the timer of a Clear that still waits on its Undo */
let pendingClear = null;
let logsRequest = 0;

function adoptGeneration(target, summary) {
    const generation = summary?.generation;
    if (generation == null || target.generation === generation) return false;
    if (pendingClear && pendingClear.generation !== generation) {
        clearTimeout(pendingClear.timer);
        pendingClear = null;
    }
    target.generation = generation;
    target.entries = [];
    target.expanded.clear();
    target.appliedThrough = 0;
    target.clearedThrough = 0;
    target.seenId = 0;
    return true;
}


function logs() {

    if (!state.logs) state.logs = createLogsState();

    return state.logs;
}


function maxId(entries) {
    return entries.length ? entries[entries.length - 1].id : 0;
}


function addEntries(incoming) {

    const target = logs();
    const known = Math.max(maxId(target.entries), target.appliedThrough || 0);
    const fresh = incoming.filter(entry => entry.id > known);

    if (fresh.length === 0) return;

    /* the server's ring size bounds the list here too */
    target.entries = target.entries.concat(fresh).slice(-(target.summary?.capacity || 2000));

    if (target.summary) {
        for (const entry of fresh) {
            target.summary.counts[entry.level] = (target.summary.counts[entry.level] || 0) + 1;
            target.summary.total++;
            target.summary.last_id = Math.max(target.summary.last_id || 0, entry.id);
            if (!target.summary.sources.includes(entry.source)) {
                target.summary.sources = [...target.summary.sources, entry.source].sort();
            }
        }
    }
}


/* Preserve streamed entries newer than a response's snapshot. */
function applyClear(target, through, summary) {
    if (!Number.isSafeInteger(through) || through <= 0 || summary?.generation !== target.generation) return false;
    target.appliedThrough = Math.max(target.appliedThrough || 0, through);
    target.entries = target.entries.filter(entry => entry.id > target.appliedThrough);
    target.expanded = new Set([...target.expanded].filter(id => id > target.appliedThrough));
    if (summary) {
        const future = target.entries.filter(entry => entry.id > (summary.last_id || 0));
        target.summary = { ...summary, counts: { ...summary.counts }, sources: [...(summary.sources || [])] };
        for (const entry of future) {
            target.summary.counts[entry.level] = (target.summary.counts[entry.level] || 0) + 1;
            target.summary.total++;
            target.summary.last_id = Math.max(target.summary.last_id || 0, entry.id);
            if (!target.summary.sources.includes(entry.source)) target.summary.sources.push(entry.source);
        }
    }
    return true;
}

export async function refreshLogs(incremental = false) {

    const target = logs();
    const request = ++logsRequest;
    const generation = target.generation;
    target.loading = !incremental;
    touch("logs");

    const beforeClear = target.appliedThrough || 0;
    const after = incremental ? Math.max(maxId(target.entries), beforeClear) : 0;
    const result = await apiRequest(`/api/logs${query({ after: after || undefined })}`);

    if (request !== logsRequest || target.generation !== generation) return false;
    target.loading = false;

    if (!result.ok) {
        target.error = result.error;
        touch("logs");
        return false;
    }

    target.error = null;
    const summary = result.payload.summary;
    if (incremental && summary?.generation != null && summary.generation !== generation) return refreshLogs(false);
    if (!incremental) adoptGeneration(target, summary);
    if (target.generation === generation && (target.appliedThrough || 0) !== beforeClear) { touch("logs"); return false; }
    const future = target.entries.filter(entry => entry.id > (summary?.last_id || 0));
    if (!incremental) target.entries = [];
    addEntries(result.payload.entries || []);
    target.summary = summary || target.summary;
    if (!incremental) addEntries(future);
    markSeen();
    state.logsModal?.setSubtitle(logsSubtitle(target));
    touch("logs");

    return true;
}


function markSeen() {

    const target = logs();

    if (!state.logsModal) return;

    target.seenId = Math.max(target.seenId, target.summary?.last_id || maxId(target.entries));
    target.unseenErrors = 0;
}


function openStream() {

    closeStream();

    if (typeof EventSource === "undefined") return;

    const target = logs();
    let first = true;

    stream = openSideStream("/api/logs/stream");
    const source = stream;

    stream.onmessage = message => {
        if (stream !== source) return;
        let data;
        try {
            data = JSON.parse(message.data);
        } catch {
            return;
        }

        if (data.type === "snapshot") {
            target.live = true;
            /* a reconnect: fetch what arrived while the stream was down */
            if (data.summary?.generation != null && data.summary.generation !== target.generation) {
                adoptGeneration(target, data.summary);
                target.summary = data.summary;
                void refreshLogs(false);
            } else if (!first) void refreshLogs(true);
            first = false;
        } else if (data.type === "entry" && data.entry) {
            addEntries([data.entry]);
            markSeen();
        } else if (data.type === "cleared") {
            if (!applyClear(target, data.through, data.summary)) void refreshLogs(false);
        }

        state.logsModal?.setSubtitle(logsSubtitle(target));
        touch("logs");
    };

    stream.onerror = () => {
        if (stream !== source) return;
        target.live = false;
        touch("logs");
    };
}


function closeStream() {

    if (stream) {
        stream.close();
        stream = null;
    }

    if (state.logs) state.logs.live = false;
}


const actions = {

    level(value) {
        logs().level = value;
        touch("logs");
    },

    source(value) {
        logs().source = value;
        touch("logs");
    },

    text(value) {
        logs().text = String(value ?? "");
        touch("logs");
    },

    toggle(id) {
        const expanded = logs().expanded;
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        touch("logs");
    },

    refresh() {
        return refreshLogs(false);
    },

    /* M5-4: no confirmation; the entries leave at once and a toast offers
       Undo. The DELETE (which rotates the file) runs when it expires. */
    clear() {
        const target = logs();
        if (pendingClear) return;
        const { last_id: through, generation } = target.summary || {};
        if (!Number.isSafeInteger(through) || through <= 0 || generation === null || generation === undefined || generation === "") {
            target.error = "The clear boundary is unavailable. Refresh the log before clearing.";
            touch("logs");
            return;
        }
        const params = new URLSearchParams({ through: String(through), generation });
        target.clearedThrough = through;
        touch("logs");

        const operation = { timer: null, generation };
        pendingClear = operation;
        const undo = () => {
            if (pendingClear !== operation || operation.timer === null) return;
            clearTimeout(operation.timer);
            pendingClear = null;
            target.clearedThrough = 0;
            touch("logs");
        };

        operation.timer = setTimeout(async () => {
            operation.timer = null;
            const result = await apiRequest(`/api/logs?${params}`, { method: "DELETE" });
            if (pendingClear !== operation || target.generation !== generation) return;
            pendingClear = null;
            target.clearedThrough = 0;
            if (!result.ok) target.error = result.error;
            else if (applyClear(target, through, result.payload?.summary)) target.error = null;
            else {
                target.error = "The server did not confirm this log generation. Refresh to verify what remains.";
                void refreshLogs(false);
            }
            state.logsModal?.setSubtitle(logsSubtitle(target));
            touch("logs");
        }, target.undoMs);

        showToast({ message: "Log cleared from view", actionLabel: "Undo", duration: target.undoMs, onAction: undo });
    },

    copy(entry) {
        const text = JSON.stringify(entry, null, 2);
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).catch(() => {});
        }
    }
};


/* Download and Clear sit in a "More" menu (M5-4), a native <details> */
function overflowMenu() {

    const menu = document.createElement("details");
    menu.className = "logs-overflow";

    const summary = document.createElement("summary");
    summary.className = "ghost button logs-overflow-toggle";
    summary.setAttribute("aria-label", "More log actions");
    summary.textContent = "More";
    menu.append(summary);

    const list = document.createElement("div");
    list.className = "logs-overflow-menu";
    list.setAttribute("role", "menu");

    const download = document.createElement("a");
    download.className = "ghost button logs-download";
    download.href = "/api/logs/download";
    download.setAttribute("download", "");
    download.setAttribute("role", "menuitem");
    download.textContent = "Download";
    download.addEventListener("click", () => { menu.open = false; });

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "ghost danger logs-clear";
    clear.setAttribute("role", "menuitem");
    clear.textContent = "Clear";
    clear.addEventListener("click", () => { menu.open = false; actions.clear(); });

    list.append(download, clear);
    menu.append(list);

    return menu;
}


export async function openLogs() {

    if (state.logsModal && state.logsModal.isOpen()) return state.logsModal;

    state.logsModal = null;

    const target = logs();
    let dispose = () => {};

    const handle = Modal.open({
        title: "Logs",
        subtitle: logsSubtitle(target),
        size: "large",
        className: "logs-modal",
        footer: Modal.row(
            Modal.button("Refresh", "ghost", () => actions.refresh()),
            overflowMenu()
        ),
        onClose: () => {
            dispose();
            closeStream();
            state.logsModal = null;
        }
    });

    state.logsModal = handle;
    dispose = mountInModal(handle, () => LogsBody({ logs: state.logs, actions }), ["logs"]);

    await refreshLogs(false);
    if (state.logsModal === handle) openStream();

    return handle;
}


async function pollBadge() {

    if (badgeDisabled || state.logsModal) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;

    const target = logs();
    const result = await apiRequest(`/api/logs${query({ level: "error", after: target.seenId || undefined, limit: 100 })}`);

    if (!result.ok) {
        /* a scoped token cannot read the log: no badge for it */
        if (result.status === 401 || result.status === 403) stopLogBadge(true);
        return;
    }

    const lastId = result.payload.summary?.last_id || 0;

    if (!target.badgePrimed) {
        /* the first check only learns where "now" is */
        target.badgePrimed = true;
        target.seenId = Math.max(target.seenId, lastId);
        target.unseenErrors = 0;
    } else if (lastId < target.seenId) {
        /* the server restarted and numbers its entries from 1 again */
        target.seenId = 0;
    } else {
        target.unseenErrors = (result.payload.entries || []).length;
    }

    touch("logs");
}


export function startLogBadge() {

    bind(["logs"], () => {
        const badge = el("logsBadge");
        const count = state.logs?.unseenErrors || 0;
        if (!badge) return;
        badge.hidden = count === 0;
        badge.textContent = count > 99 ? "99+" : String(count);
    });

    pollBadge();
    badgeTimer = setInterval(pollBadge, state.logBadgePollMs);
}


export function stopLogBadge(disable = false) {

    if (badgeTimer) clearInterval(badgeTimer);
    badgeTimer = null;
    if (disable) badgeDisabled = true;
}


/* Console errors go to the same log, at most ten a minute, without repeats. */
export function installPanelErrorReporting(target = typeof window !== "undefined" ? window : null) {

    if (!target || typeof target.addEventListener !== "function") return () => {};

    const recent = new Map();

    const report = (message, details) => {
        const text = String(message || "Unknown console error").slice(0, 2000);
        const now = Date.now();
        for (const [key, at] of recent) if (now - at > 60_000) recent.delete(key);
        if (recent.has(text) || recent.size >= 10) return;
        recent.set(text, now);
        apiRequest("/api/logs", { json: { level: "error", message: `Console: ${text}`, details } });
    };

    /* "Script error." is all a browser reveals about a cross-origin
       script (usually an extension) — nothing the log could act on */
    const onError = event => !event.filename && !event.error && /^Script error\.?$/.test(event.message || "") ? undefined : report(event.message, {
        file: event.filename,
        line: event.lineno,
        column: event.colno,
        stack: event.error?.stack ? String(event.error.stack).slice(0, 4000) : undefined
    });

    const onRejection = event => {
        const reason = event.reason;
        report(reason?.message || String(reason), {
            stack: reason?.stack ? String(reason.stack).slice(0, 4000) : undefined
        });
    };

    target.addEventListener("error", onError);
    target.addEventListener("unhandledrejection", onRejection);

    return () => {
        target.removeEventListener("error", onError);
        target.removeEventListener("unhandledrejection", onRejection);
    };
}


/* tests drive the badge without waiting for its timer */
export const logsInternals = { pollBadge };
