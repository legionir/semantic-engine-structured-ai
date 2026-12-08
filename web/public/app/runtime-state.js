/*
|--------------------------------------------------------------------------
| Event reducer
|--------------------------------------------------------------------------
|
| reduce(state, event) applies one runtime event to the store's state and
| reports which screen regions changed and which side effects the event
| asks for. It never touches the DOM and never performs I/O, so the
| console's whole event semantics can be tested in Node.
|
| Effects are returned, not run. The caller runs them only for live
| events: a snapshot replay must redraw the past, not re-trigger it (a
| replayed settings:changed used to reload settings, a replayed
| session:switched used to refetch the session).
|--------------------------------------------------------------------------
*/

import { LIMITS } from "./store.js";
import { eventCap, trimEvents } from "./event-retention.js";
import { agentNode, archiveCurrentExecution, resetRun } from "./execution-model.js";
import { reduceExecution } from "./execution-events.js";
import { normalizeConversationMessage, rewindTranscript, TURN_REFRESH_TYPES } from "./conversation-model.js";
import { reduceDiscussion } from "./discussion-model.js";
import { reduceRunExtras } from "./run-extras.js";
import { appendModelDelta } from "./stream-preview.js";


export function eventVisibleForProject(state, event) {

    if (!state.currentProjectId || !event || !event.project_id) {
        return true;
    }

    return event.project_id === state.currentProjectId;
}


/* startedAt: when the server says the run began, so a reload keeps the clock */
function setRunStatus(state, status, startedAt = null) {

    state.status = status;

    if (status !== "running") {
        state.stopPending = false;
        state.activeProjectId = null;
        state.startedAt = null;
    } else {
        state.startedAt = startedAt || state.startedAt || Date.now();
    }
}


/*
| C3-2 / U8: the composer is in exactly one of four phases, read from the
| state the server and the browser keep — never stored on its own, so it
| cannot drift. A run that ends (completed, failed or cancelled) moves it
| back to idle on the same event: setRunStatus clears stopPending.
*/
const COMPOSER_PHASES = Object.freeze(["idle", "sending", "running", "stopping"]);

function composerPhase(state) {

    if (state.status === "running") return state.stopPending ? "stopping" : "running";

    return state.submitting || state.uploading ? "sending" : "idle";
}


export { COMPOSER_PHASES, composerPhase, setRunStatus, syncQueuePeak };


function syncQueuePeak(state) {

    const items = state.queue && state.queue.project_id === state.currentProjectId
        ? (state.queue.items || [])
        : [];

    if (items.length > 0) {
        const total = items.length + (state.status === "running" ? 1 : 0);
        state.queuePeakTotal = Math.max(state.queuePeakTotal || 0, total);
    } else if (state.status !== "running") {
        state.queuePeakTotal = 0;
    }
}


function appendLogRow(state, event) {

    state.logSeq += 1;

    state.logRows.push({
        id: state.logSeq,
        event,
        at: event.at || Date.now()
    });

    if (state.logRows.length > LIMITS.logRows) {
        state.logRows = state.logRows.slice(-LIMITS.logRows);
    }
}


export function reduce(state, event) {

    const regions = new Set(["log"]);
    const effects = [];

    if (!eventVisibleForProject(state, event)) {
        return { regions: new Set(), effects };
    }

    /* a project's background turn belongs to that project's tab, not to
       the default conversation on screen; the default view follows only
       the project it sent a task to (a labelled multi-project run) */
    if (
        !state.currentProjectId && event.background === true &&
        event.project_id && event.project_id !== state.activeProjectId
    ) {
        if (event.type === "run:status" && event.status !== "running") {
            effects.push({ type: "runSettled", projectId: event.project_id });
        }
        appendLogRow(state, event);
        return { regions, effects };
    }

    /* the metadata shadow of another conversation's event (a project
       stream sees unscoped events this way): logged, never applied */
    if (event.aggregate === true) {
        appendLogRow(state, event);
        return { regions, effects };
    }

    if (event.plan) {
        state.plan = event.plan;
        regions.add("plan").add("run");
    }

    /* every event is kept so a turn's execution block can be redrawn */
    state.events.push(event);

    state.events = trimEvents(state.events, eventCap(state, LIMITS.events), state.messages); /* plan U5 */

    if (TURN_REFRESH_TYPES.has(event.type)) {
        regions.add("chat");
    }

    const tree = () => regions.add("tree");

    reduceRunExtras(state, event, regions);

    /* agents, delegations, hooks, tool calls, loops: the execution tree */
    if (reduceExecution(state, event)) tree();

    switch (event.type) {

        case "run:start":
            archiveCurrentExecution(state);
            resetRun(state);
            state.currentTask = event.task;
            state.currentRunId = event.run_id || null;
            agentNode(state, "main_agent", 0, { task: event.task });
            setRunStatus(state, "running");
            state.lastRunError = null;
            regions.add("tree").add("run").add("approvals");
            break;

        /* UI-2.2/2.4: the terminal error outlives the run, on the card */
        case "run:error":
            state.lastRunError = {
                message: typeof event.message === "string" ? event.message : "",
                cancelled: Boolean(event.cancelled),
                code: event.code || null,
                at: event.at || Date.now()
            };
            regions.add("run");
            break;

        /* RT-10: 80% of the run budget is spent; the Execution panel offers +3 min */
        case "run:budget_warning":
            state.budgetWarning = {
                max_run_ms: Number(event.max_run_ms) || 0,
                remaining_ms: Number(event.remaining_ms) || 0,
                at: Date.now()
            };
            regions.add("run").add("tree");
            break;

        /* RT-13: written files no open step names; the next plan the run
           sends (any event carrying event.plan) replaces this one and so
           clears the mark */
        case "plan:stale":
            if (state.plan && state.plan.exists) {
                state.plan = { ...state.plan, stale: { files: event.files || [], at: event.at || Date.now() } };
                regions.add("plan").add("run");
            }
            break;

        case "approval:request":
            state.approvals.set(event.id, event);
            regions.add("approvals");
            break;

        case "approval:resolved":
            state.approvals.delete(event.id);
            regions.add("approvals");
            break;

        case "run:end":
            for (const agent of state.agents.values()) {
                if (agent.status === "running") agent.status = "done";
            }
            tree();
            break;

        case "run:status":
            setRunStatus(state, event.status);
            state.waiting = null;
            syncQueuePeak(state);
            regions.add("run").add("chat");
            /* a multi-project composer run is a sequence of labelled tasks */
            if (event.status !== "running") effects.push({ type: "runSettled", projectId: event.project_id || null });
            break;

        case "request:rate_wait":
            state.waiting = {
                agent: event.agent,
                role: event.role,
                model: event.model || null,
                rate_limited: true,
                wait_ms: event.wait_ms || 0,
                since: Date.now()
            };
            regions.add("run").add("chat");
            break;

        case "request:rate_clear":
            if (state.waiting?.rate_limited) {
                state.waiting = { ...state.waiting, rate_limited: false, wait_ms: 0 };
                regions.add("run").add("chat");
            }
            break;

        case "request:start":
            state.waiting = { agent: event.agent, role: event.role, model: event.model || null, since: event.at || Date.now() };
            regions.add("chat");
            break;

        case "model:delta": /* plan P5: the answer as it is written (stream-preview.js) */
            if (state.waiting) state.waiting = appendModelDelta(state.waiting, event); regions.add("chat"); break;

        case "request:end":
            state.waiting = null;
            regions.add("chat");
            break;

        case "session:message":
            /* the server owns the conversation; the browser draws what it is told */
            state.messages.push(normalizeConversationMessage(event.message, state.messages));
            regions.add("chat");
            break;

        case "session:rewound":
            rewindTranscript(state, event);
            regions.add("chat");
            break;

        case "session:switched": {
            const same = state.session && event.session && state.session.id === event.session.id;
            state.session = event.session;
            regions.add("header");
            /* another console moved to a different conversation: load it */
            if (!same && event.session) effects.push({ type: "refreshSession", id: event.session.id });
            break;
        }

        case "settings:changed":
            effects.push({ type: "loadSettings" });
            break;

        /* P1-07: a resource warning appeared or cleared */
        case "system:resources":
            effects.push({ type: "systemChanged" });
            break;

        /* agent/update: an update moved on (every browser: why new tasks wait) */
        case "update:status":
            state.update = event.update || null;
            regions.add("update");
            effects.push({ type: "updateChanged" });
            break;

        /* P5-07: a scheduled job started, ended or was skipped */
        case "schedule:run":
            effects.push({ type: "scheduleRun", status: event.status, name: event.name, detail: event.detail || "", projectId: event.project_id || null });
            break;

        /* P1-06: a restart cut conversations off */
        case "session:interrupted":
            effects.push({ type: "refreshInterrupted" });
            break;

        case "queue:changed":
            if ((event.project_id || null) === (state.currentProjectId || null)) {
                state.queue = { project_id: event.project_id, paused: Boolean(event.paused), items: event.items || [] };
                syncQueuePeak(state);
                regions.add("queue").add("run");
            }
            break;

        case "session:cleared":
            resetRun(state, true);
            state.plan = null;
            state.queuePeakTotal = 0;
            state.messages = [];
            state.logRows = [];
            setRunStatus(state, "idle");
            regions.add("chat").add("tree").add("approvals").add("plan").add("run");
            break;

        case "discussion:start":
        case "discussion:message":
        case "discussion:observer":
        case "discussion:round":
        case "discussion:finish":
        case "discussion:error":
            if (reduceDiscussion(state, event)) {
                regions.add("discussion").add("composer");
            }
            break;

        default:
            break;
    }

    /* session:cleared emptied the log; its own row is the first of the new list */
    appendLogRow(state, event);

    return { regions, effects };
}
