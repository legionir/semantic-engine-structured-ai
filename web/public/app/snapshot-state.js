/*
| A snapshot replaces the picture: the conversation and the settings come
| from the snapshot itself, the run is redrawn by replaying its events
| (without their side effects), and the pending approvals and the status
| are authoritative last.
|
| The clocks come from the server too: the run's start (started_at) and the
| model request still in flight (its request:start event carries `at`), so
| a reload does not start the timers again from zero.
*/

import { reduce, setRunStatus, syncQueuePeak } from "./runtime-state.js";
import { resetRun } from "./execution-model.js";
import { normalizeConversationMessages } from "./conversation-model.js";
import { applyPendingView } from "./project-view-memory.js";


const toMs = value => (value ? new Date(value).getTime() || null : null);


export function applySnapshot(state, snapshot) {

    const kept = /* plan U5: a resumed stream sends only the events after events_since */ Number.isInteger(snapshot.events_since) ? state.events.filter(event => event.seq <= snapshot.events_since) : [];
    /* a reconnect keeps its clock; another project's clock is never borrowed */
    const sameProject = (snapshot.project_id || null) === (state.snapshotProjectId ?? (snapshot.project_id || null));
    const wasRunning = state.status === "running" && sameProject ? state.startedAt : null;
    resetRun(state, true);
    state.events = [];
    state.logRows = [];

    state.plan = snapshot.plan || null;
    state.workspace = snapshot.workspace; state.workspaceDir = snapshot.workspace_dir || null;
    state.model = snapshot.model;
    state.approvalMode = snapshot.approval_mode ?? null;
    state.autoContinue = Boolean(snapshot.auto_continue);

    if (snapshot.settings) {
        state.settings = snapshot.settings;
    }

    state.messages = normalizeConversationMessages(snapshot.messages);
    state.session = snapshot.session || null;
    /* a reload mid-discussion resumes the transcript at the right round */
    state.discussion = snapshot.discussion || null;
    state.sessions = snapshot.sessions || [];
    state.queue = snapshot.queue || null;
    state.interrupted = Array.isArray(snapshot.interrupted) ? snapshot.interrupted : [];
    state.conversationMode = snapshot.conversation || null;
    /* agent/update: an update in flight, and a server that came back as another version */
    state.update = snapshot.update || null;
    if (snapshot.server && snapshot.server.commit) {
        if (!state.serverBuild) state.serverBuild = snapshot.server;
        else if (state.serverBuild.commit !== snapshot.server.commit) state.serverChanged = true;
    }

    if (Array.isArray(snapshot.conversations)) {
        state.conversations = snapshot.conversations;
    }
    state.waiting = null;
    state.lastRunError = null;

    for (const event of [...kept, ...(snapshot.events || [])]) {
        /* messages are authoritative in snapshot.messages; replaying their
           transport events would duplicate every bubble */
        if (event.type !== "session:message") {
            reduce(state, event);
        }
    }

    if (snapshot.error?.code === "CONVERSATION_SAVE_FAILED") {
        state.lastRunError = { ...snapshot.error, at: toMs(snapshot.finished_at), cancelled: false };
    }

    for (const approval of snapshot.pending_approvals || []) {
        state.approvals.set(approval.id, approval);
    }

    /* replayed events may have set a status of their own; the snapshot's wins */
    state.startedAt = null;
    setRunStatus(state, snapshot.status, toMs(snapshot.started_at) || wasRunning);
    syncQueuePeak(state);
    state.reconnecting = false;
    state.reconnectBanner = false;
    state.projectLoading = false;
    state.snapshotProjectId = snapshot.project_id || null;
    /* the blocks the operator opened or closed in this project come back */
    state.pendingScroll = applyPendingView(state);
}
