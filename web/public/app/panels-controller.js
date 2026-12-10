/*
|--------------------------------------------------------------------------
| Panels
|--------------------------------------------------------------------------
|
| Mounts the page views on their store regions, derives the run controls
| from the store, and opens the Execution, Events and (on small screens)
| Plan modals. Execution and Events live in a hidden row and open as header
| modals. A modal draws its own copy of the view from the store (class
| names only, so every id stays unique on the page); nothing is moved
| between the page and the dialog, so closing one can never strand a node.
| Both copies share the actions below, so the filter, the type and the
| open archived runs stay the same in each.
*/

import { state, touch } from "./store.js";
import { bind, html, mount, mountInModal, stickInside, stickToBottom } from "./dom.js";
import { currentRun, runProgress, treeSummary } from "./execution-model.js";
import { ExecutionPanel } from "./execution-view.js";
import { Plan, planSummary } from "./plan-view.js";
import { Chat, waitingText } from "./chat.js";
import { EventsPanel } from "./event-view.js";
import { approvals, el, openCallByKey, openCallDetail } from "./console-core.js";
import { mountDiscussionComposer } from "./discussion-controller.js";
import { openTaskChanges } from "./changes-controller.js";
import { openReview } from "./quality-controller.js";
import { deleteMessage, editMessage, isRewindable } from "./message-actions.js";
import { OutcomeView } from "./run-outcome.js";
import { mountSandboxNotice } from "./sandbox-notice.js";
import { apiFetch } from "./auth-transport.js";
import { composerPhase } from "./runtime-state.js";
import { showToast } from "../ui/toast.js";


/* U2 / UI-5.2: the Execution header sums the run up: agents and calls,
   and, when a plan exists, where the task stands */
function executionSubtitle(state) {

    return [treeSummary(currentRun(state)), planSummary(state.plan)]
        .filter(Boolean).join(" \u00b7 ") || null;
}


export function openExecutionModal() {

    if (state.executionModal && state.executionModal.isOpen()) {
        return state.executionModal;
    }

    /* A modal can be removed by browser/navigation cleanup without the
       component callback running. Do not let that stale handle block every
       future Execution click. */
    state.executionModal = null;

    let disposers = [];

    const handle = Modal.open({
        title: "Execution",
        subtitle: executionSubtitle(state),
        size: "large",
        className: "execution-modal",
        onClose: () => {
            for (const dispose of disposers) dispose();
            state.executionModal = null;
        }
    });

    disposers = [
        mountInModal(
            handle,
            () => ExecutionPanel({
                run: currentRun(state),
                archive: state.archive,
                openIds: state.openArchiveIds,
                onToggle: toggleArchivedRun,
                onOpenCall: openCallDetail,
                onIncreaseBudget: increaseRunBudget,
                progress: runProgress(state)
            }),
            /* the progress bar reads the plan and the run status too, so a
               plan-only event must redraw it (M5-2) */
            ["tree", "plan", "run"]
        ),
        bind(["tree", "plan"], () => handle.setSubtitle(executionSubtitle(state)))
    ];

    state.executionModal = handle;

    return handle;
}


/*
| RT-10: "Increase by 3 min". A live MAX_RUN_MS change moves the running
| deadline (run-limits), so the new limit is the budget the warning
| reported plus three minutes.
*/
export async function increaseRunBudget() {

    const warning = state.budgetWarning;

    if (!warning || state.budgetExtending) return;

    state.budgetExtending = true;
    touch("tree", "run");

    let failure = null;

    try {
        const response = await apiFetch("/api/settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ key: "MAX_RUN_MS", value: Math.round(warning.max_run_ms + 3 * 60 * 1000) })
        });
        if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            failure = payload.error || `request failed (${response.status})`;
        }
    } catch (error) {
        failure = error.message || "network error";
    }

    state.budgetExtending = false;

    if (failure) {
        showToast({ message: `Could not extend the run budget: ${failure}`, actionLabel: "Retry", onAction: increaseRunBudget, duration: 8000 });
    } else {
        state.budgetWarning = null;
        showToast({ message: "Run budget extended by 3 minutes." });
    }

    touch("tree", "run");
}


export function openEventsModal() {

    if (state.eventsModal && state.eventsModal.isOpen()) {
        return state.eventsModal;
    }

    state.eventsModal = null;

    let dispose = () => {};

    const handle = Modal.open({
        title: "Events",
        size: "large",
        className: "events-modal",
        onClose: () => {
            dispose();
            state.eventsModal = null;
        }
    });

    dispose = mountInModal(
        handle,
        () => EventsPanel({
            state,
            onOpenCallKey: openCallByKey,
            onFilter: setLogFilter,
            onType: setLogType,
            onClear: clearLogRows
        }),
        ["log"],
        {},
        "",
        stickInside(".log")
    );

    state.eventsModal = handle;

    return handle;
}


function toggleArchivedRun(id, open) {

    if (open) state.openArchiveIds.add(id);
    else state.openArchiveIds.delete(id);
}


function setLogFilter(text) {

    state.logFilterText = String(text ?? "");
    state.logFilter = state.logFilterText.trim().toLowerCase();
    touch("log");
}


function setLogType(type) {

    state.logType = String(type ?? "");
    touch("log");
}


/* clearing the panel clears its rows; the type list follows what is left */
function clearLogRows() {

    state.logRows = [];
    touch("log");
}


export function toggleChatRawMode() {

    state.chatRawMode = !state.chatRawMode;
    touch("chat", "header");
    return state.chatRawMode;
}


/*
| The page draws the conversation and the plan. Execution and Events have
| no page copy: they are drawn only while their modal is open.
*/
export function mountViews() {

    mount(el("plan"), () => Plan({ plan: state.plan }), ["plan"]);

    mount(
        el("chat"),
        () => Chat({
            state,
            /* the operator's own choice for a block: it outlives the automatic one */
            onToggleExecution: (key, open) => {
                (open ? state.openExecutionKeys : state.closedExecutionKeys).add(key);
                (open ? state.closedExecutionKeys : state.openExecutionKeys).delete(key);
            },
            onOpenChanges: runId => openTaskChanges(runId),
            onReview: () => openReview(),
            onOpenCall: openCallByKey,
            onEditMessage: editMessage,
            onDeleteMessage: deleteMessage,
            canRewind: isRewindable
        }),
        ["chat"],
        {},
        stickToBottom
    );

    bind(["plan"], () => {
        const summary = el("planSummary");
        if (summary) summary.textContent = planSummary(state.plan);
    });

    bind(["header"], () => {

        const set = (id, text) => {
            const target = el(id);
            if (target) target.textContent = text;
        };

        /* the only place the UI names the workspace: fixed at start, so just its folder; the full path stays reachable via title */
        set("workspace", state.workspaceDir ? `workspace ${state.workspaceDir}` : "");
        { const w = el("workspace"); if (w && state.workspaceDir) w.setAttribute("title", `workspace: ${state.workspaceDir}`); }
        set("sessionTitle", state.session ? state.session.title || "new conversation" : "");

        const formatToggle = el("chatFormatToggle");
        if (formatToggle) {
            const raw = Boolean(state.chatRawMode);
            formatToggle.textContent = raw ? "Raw · on" : "Raw · off";
            formatToggle.setAttribute("aria-pressed", raw ? "true" : "false");
        }

        /* the header pair of policy controls (Settings draws its own pair
           from the same state) */
        const approvalMode = el("approvalMode");
        if (approvalMode) {
            approvalMode.value = state.composerPlanMode ? "plan" : (state.approvalMode || "auto");
        }

        const taskField = el("task");
        if (taskField) {
            taskField.placeholder = state.composerPlanMode
                ? "Describe the plan and completion goal (writes stay blocked until you approve the plan)"
                : "Describe a task, for example: find the slowest test and explain why. Type @ to point at a file; paste a screenshot to attach it";
        }

        const autoContinue = el("autoContinue");
        if (autoContinue) autoContinue.checked = Boolean(state.autoContinue);
    });

    bindRunControls();

    /* UI-2.2/2.3/2.4: the end-of-run card above the composer */
    mount(el("runOutcome"), OutcomeView, ["run", "health", "composer"]);
    mountSandboxNotice();

    bind(["approvals"], () => approvals.sync());

    mountDiscussionComposer();
}


let runTimer = null;


/* what the agent is doing, worded so it never reads as the connection */
const AGENT_STATUS = Object.freeze({
    idle: "idle",
    running: "running",
    done: "done",
    failed: "task failed",
    cancelled: "stopped",
    /* a project was just opened and its conversation is on its way */
    loading: "loading…"
});


let waitingTimer = null;


/*
| One button runs, stops and queues, from the run and the box:
|
|   no task, box empty     Run task, disabled
|   no task, box filled    Run task
|   task, box empty        Stop
|   task, box filled       Queue message (Stop where the run takes no queue)
|
| Attachments count as a filled box. Run and Queue submit the form; Stop
| is a plain button (console.js cancels the run).
*/
/* "12.3" under 100 seconds, "245" after: fits a 36px button, no unit */
export function elapsedLabel(ms) {

    const seconds = Math.max(0, ms) / 1000;
    return seconds < 100 ? seconds.toFixed(1) : String(Math.floor(seconds));
}


export function runButtonMode({ running, filled, queueable }) {

    if (!running) return "run";

    return filled && queueable ? "queue" : "stop";
}


function composerFilled() {

    return Boolean(String(el("task")?.value || "").trim()) || state.attachments.length > 0;
}


/* status pill, the run button and the run timer are derived from the store */
function bindRunControls() {

    bind(["run", "composer", "attachments", "discussion", "plan", "queue", "tree"], () => {

        const text = el("statusText");
        const run = el("runButton");
        const running = state.status === "running";

        /* the agent's state only: the link to the server is the health chip's */
        if (text) {
            const status = state.projectLoading ? "loading" : (state.status || "idle");
            const label = AGENT_STATUS[status] || status;
            text.textContent = label;
            text.className = `status-pill ${status}${state.reconnecting ? " stale" : ""}`;
            text.title = `Agent: ${label}${state.reconnecting ? " (last known, reconnecting to the server)" : ""}`;
            text.setAttribute("aria-label", text.title);
        }

        /* a running conversation takes more messages: they wait in its
           queue (P1-04); a project's also reach the running turn with
           "Correct now" */
        const queueable =
            running && (state.taskScopeMode || "current") !== "multiple";

        if (run) {
            const filled = composerFilled();
            const mode = runButtonMode({ running, filled, queueable });
            const locked = state.uploading || state.submitting;

            run.dataset.mode = mode;
            const form = run.closest("form");
            if (form) form.dataset.phase = composerPhase(state); /* C3-2: idle, sending, running or stopping */
            run.type = mode === "stop" ? "button" : "submit";
            run.classList.toggle("is-stop", mode === "stop");
            run.classList.toggle("is-queue", mode === "queue");

            if (mode === "stop") {
                /* a message being sent emptied the box: no Stop under the thumb */
                run.disabled = state.stopPending || state.submitting;
                run.textContent = state.stopPending ? "Stopping…" : "Stop";
            } else if (mode === "queue") {
                run.disabled = locked;
                run.textContent = "Queue message";
            } else {
                run.disabled = locked || !filled || Boolean(state.projectLoading);
                run.textContent = state.uploading ? "Uploading files…" : state.projectLoading ? "Loading…" : "Run task";
            }

            const progress = runProgress(state);
            run.classList.toggle("has-progress", progress.visible);
            run.classList.toggle("is-indeterminate", progress.visible && progress.indeterminate);

            if (progress.visible) {
                run.dataset.progress = String(progress.percent);
                run.title = progress.title;
            } else {
                delete run.dataset.progress;
                run.removeAttribute("title");
            }
        }

        /* a sent message is edited or deleted only between tasks */
        el("chat")?.classList.toggle("is-running", running);

        const correct = el("correctButton");

        if (correct) correct.hidden = !queueable || !state.currentProjectId;

        /* the seconds shown over the run button while the turn runs */
        if (state.status === "running" && !runTimer) {
            runTimer = setInterval(() => {
                if (typeof document !== "undefined" && document.hidden) return;
                const timer = el("runTimer");
                if (timer && state.startedAt) timer.textContent = elapsedLabel(Math.max(0, Date.now() - state.startedAt));
            }, 250);
        } else if (state.status !== "running" && runTimer) {
            clearInterval(runTimer);
            runTimer = null;
            const timer = el("runTimer");
            if (timer) timer.textContent = "";
        }
    });

    /*
    | Only the elapsed text of the waiting bubble changes while the
    | endpoint works; the conversation itself is not redrawn for it.
    */
    bind(["chat"], () => {

        if (state.waiting && !waitingTimer) {
            waitingTimer = setInterval(() => {
                if (typeof document !== "undefined" && document.hidden) return;
                const text = el("chat")?.querySelector(".bubble.pending .text");
                if (text && state.waiting) text.textContent = waitingText(state.waiting);
            }, 250);
        } else if (!state.waiting && waitingTimer) {
            clearInterval(waitingTimer);
            waitingTimer = null;
        }
    });
}


function isMobilePlanViewport() {

    if (typeof window === "undefined") return false;
    if (typeof window.matchMedia === "function") {
        return window.matchMedia("(max-width: 900px)").matches;
    }
    return Number(window.innerWidth || 0) <= 900;
}


export function openPlanModal() {

    if (!isMobilePlanViewport() || (state.planModal && state.planModal.isOpen())) return;

    let dispose = () => {};

    const handle = Modal.open({
        title: "Plan",
        subtitle: planSummary(state.plan) || null,
        size: "large",
        className: "plan-modal",
        onClose: () => {
            dispose();
            state.planModal = null;
        }
    });

    dispose = mountInModal(
        handle,
        () => html`<div class="plan-view"><${Plan} plan=${state.plan} /></div>`,
        ["plan"],
        {},
        "plan-modal-content"
    );

    state.planModal = handle;
}
