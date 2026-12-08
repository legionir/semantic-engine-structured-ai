/*
|--------------------------------------------------------------------------
| Event stream
|--------------------------------------------------------------------------
|
| One EventSource per visible project. Each message is reduced and drawn in
| one batch; a snapshot is reduced in full and drawn once. Side effects an
| event asks for run for live events only.
*/

import { batch, REGIONS, state, touch } from "./store.js";
import { reduce } from "./runtime-state.js";
import { applySnapshot as reduceSnapshot } from "./snapshot-state.js";
import { refreshSession } from "./history-controller.js";
import { loadSettings } from "./settings-controller.js";
import { projectRunSettled } from "./queue-controller.js";
import { refreshSystemWarnings, updateChanged } from "./system-view.js";
import { refreshInterrupted } from "./interrupted-controller.js";
import { onMcpEvent } from "./mcp-controller.js";
import { authenticatedUrl } from "./auth-transport.js";
import { reconnectDelay } from "./backoff.js";
import { restoreScroll } from "./project-switch.js";
import { loadGatewayHealth, probeServer } from "./health-controller.js";
import { refreshSchedules } from "./schedules-controller.js";
import { notifyError } from "./console-core.js";


/*
| The summary of every conversation (tabs, notifications) arrives beside
| the events and is not one of them: whoever shows it subscribes here, so
| this module does not depend on its readers.
*/
const summaryListeners = new Set();

export function onConversationSummary(listener) {

    summaryListeners.add(listener);

    return () => summaryListeners.delete(listener);
}


function applySummary(conversations) {

    for (const listener of summaryListeners) {
        listener(conversations);
    }
}


/*
| Side effects an event asks for. Run for live events only: a snapshot or
| a stored session is replayed to redraw the past, not to re-trigger it.
*/
function runEffects(effects) {

    for (const effect of effects) {

        if (effect.type === "runSettled") {
            projectRunSettled(effect.projectId);
        } else if (effect.type === "loadSettings") {
            loadSettings();
        } else if (effect.type === "refreshSession") {
            refreshSession(effect.id);
        } else if (effect.type === "systemChanged") {
            refreshSystemWarnings();
        } else if (effect.type === "updateChanged") {
            updateChanged();
        } else if (effect.type === "refreshInterrupted") {
            refreshInterrupted();
        } else if (effect.type === "scheduleRun") {
            scheduleRun(effect);
        }
    }
}


/*
| P5-07: the open Schedules panel follows its jobs. A failed run shows in
| its own conversation; looking at another one, a line here says so.
*/
function scheduleRun(effect) {

    if (state.schedulesModal?.isOpen()) refreshSchedules();

    if (effect.status === "failed" && effect.projectId !== (state.currentProjectId || null)) {
        notifyError(`Scheduled job "${effect.name}" failed${effect.detail ? `: ${effect.detail}` : ""}`);
    }
}


/* one live event: reduce it, redraw what changed once, then run its effects */
function apply(event) {

    let result = null;

    batch(() => {

        if (state.reconnecting) {
            state.reconnecting = false;
            state.reconnectBanner = false;
            touch("run", "header");
        }

        result = reduce(state, event);

        if (result.regions.size > 0) {
            touch(...result.regions);
        }
    });

    runEffects(result.effects);
}


/* a snapshot is reduced in full and drawn once */
function applySnapshot(snapshot) {

    batch(() => {
        reduceSnapshot(state, snapshot || {});
        touch(...REGIONS);
    });

    restoreScroll();

}


function eventsUrl() {

    if (state.currentProjectId) {

        return `/api/events?projectId=${encodeURIComponent(state.currentProjectId)}`;
    }

    return "/api/events";
}


/*
| Resuming (plan U5): the last stored event this page drew on a stream
| (its SSE id also names the configuration the page holds). The browser's
| own retry sends it as Last-Event-ID; when the page reconnects itself to
| the same stream it names it as `since`. Either way the server sends only
| what is new. Another stream (another project) starts from a full
| snapshot.
*/
const resume = { url: null, id: null };
let retryTimer = null;
let retryAttempt = 0;


function streamUrl() {

    const url = eventsUrl();

    if (resume.url !== url) {
        Object.assign(resume, { url, id: null });
        return url;
    }

    return resume.id ? `${url}${url.includes("?") ? "&" : "?"}since=${encodeURIComponent(resume.id)}` : url;
}


/* the browser gave up on a stream (an error status): the page retries on
   the backoff schedule (UI-5.3), jittered so clients do not re-sync, and
   never sooner than the server asked (a 429's Retry-After, S2-4) */
async function scheduleReconnect() {

    clearTimeout(retryTimer);
    const attempt = retryAttempt;
    retryAttempt = Math.min(retryAttempt + 1, 10);

    const asked = await probeServer();

    /* the page connected again while it asked (a tab shown again) */
    if (state.eventSource) return;

    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
        retryTimer = null;
        if (typeof document === "undefined" || !document.hidden) connect();
    }, reconnectDelay(attempt, asked));
}


/*
| S2-4 / B4: the link to the server is its own state, not the server's
| health. A drop marks the page reconnecting at once (the health chip
| dims, the agent pill is "last known"); only a drop that lasts
| (reconnectBannerMs, 3 s) shows the calm "Reconnecting…" banner, so a
| blip never flickers one.
*/
let bannerTimer = null;

function markReconnecting() {

    if (!state.reconnecting) {
        state.reconnecting = true;
        clearTimeout(bannerTimer);
        bannerTimer = setTimeout(() => {
            if (!state.reconnecting) return;
            state.reconnectBanner = true;
            touch("header");
        }, state.reconnectBannerMs ?? 3000);
    }

    touch("run", "header");
}


/* plan U4: a hidden tab lets go of its stream; showing it again resumes */
let hiddenTimer = null;

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {

    document.addEventListener("visibilitychange", () => {

        clearTimeout(hiddenTimer);

        if (document.hidden) {
            hiddenTimer = setTimeout(() => disconnect(), state.hiddenStreamGraceMs ?? 60000);
        } else if (!state.eventSource) {
            connect();
        }
    });
}


export function disconnect() {

    const source = state.eventSource;
    state.eventSource = null;
    clearTimeout(retryTimer);

    try {
        if (source && typeof source.close === "function") source.close();
    } catch {
        /* already closed */
    }
}


export function connect() {

    clearTimeout(retryTimer);

    if (state.eventSource && typeof state.eventSource.close === "function") {

        try {
            state.eventSource.close();
        } catch {
            /* already closed */
        }
    }

    const source =
        new EventSource(authenticatedUrl(streamUrl()));

    state.eventSource = source;

    source.onmessage = message => {

        /* a stream from a previous project must not draw into this one */
        if (state.eventSource !== source) {
            return;
        }

        let payload;

        try {
            payload = JSON.parse(message.data);
        } catch {
            return;
        }

        if (!payload || typeof payload !== "object") {
            return;
        }

        if (message.lastEventId) {
            resume.id = message.lastEventId;
        }

        /* the new project's stream is live: whatever it says first, the
           page is no longer waiting for it (the server opens with a snapshot) */
        if (state.projectLoading && payload.type !== "snapshot") {
            state.projectLoading = false;
            touch("run", "chat");
        }

        if (payload.type === "snapshot") {
            retryAttempt = 0;
            /* plan U7: back from a dropped connection, the server's health is read again */
            if (state.reconnecting) void loadGatewayHealth();
            applySnapshot(payload.snapshot);
            applySummary(state.conversations);
            /* a question a server asked before this page loaded */
            onMcpEvent({ type: "mcp:elicitation" });
            return;
        }

        /* a plan changed outside a run (an external agent over MCP) */
        if (payload.type === "plan:changed") {
            const mine = state.currentProjectId
                ? payload.project_id === state.currentProjectId
                : payload.default_project === true || !payload.project_id;
            if (mine) {
                state.plan = payload.plan || null;
                touch("plan");
                touch("run");
            }
            return;
        }

        if (payload.type === "conversations") {
            if (Array.isArray(payload.conversations)) applySummary(payload.conversations);
            return;
        }

        /* P4-10: a server's question, progress or sign-in (the event may
           be metadata only; the MCP module asks for the details) */
        if (typeof payload.type === "string" && payload.type.startsWith("mcp:")) {
            onMcpEvent(payload);
        }

        apply(payload);
    };

    source.onerror = () => {

        if (state.eventSource !== source) {
            return;
        }

        markReconnecting();

        /* a dropped connection the browser retries itself (with Last-Event-ID) */
        if (source.readyState === 2) {
            disconnect();
            void scheduleReconnect();
        }
    };
}
