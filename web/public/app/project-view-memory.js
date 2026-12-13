/*
|--------------------------------------------------------------------------
| What the page remembers for each project
|--------------------------------------------------------------------------
|
| The server keeps each project's conversation; the page keeps what the
| operator was doing in it: the attachments waiting to be sent, the queued
| message being edited, plan mode, the effort and cap fields, the blocks
| they opened or closed, the discussion draft and where the conversation
| was scrolled. Leaving a project stashes it, coming back restores it, and
| another project starts empty. The typed message itself is kept in
| localStorage per project (composer-controller's task draft).
|
| A model: it reads and writes the store and plain values only. The
| controller (project-switch.js) moves the page's own fields.
*/


const DEFAULT_KEY = "__default__";

const memory = new Map();


export function viewKey(projectId) {

    return projectId || DEFAULT_KEY;
}


/* `page`: the fields only the page holds ({ effort, maxCost, scroll }) */
export function stashView(state, projectId, page = {}) {

    memory.set(viewKey(projectId), {
        attachments: state.attachments || [],
        attachmentError: state.attachmentError || null,
        editingQueueItem: state.editingQueueItem || null,
        composerPlanMode: Boolean(state.composerPlanMode),
        openExecutionKeys: new Set(state.openExecutionKeys || []),
        closedExecutionKeys: new Set(state.closedExecutionKeys || []),
        discussionDraft: state.discussionDraft || "",
        discussionSelection: Array.isArray(state.discussionSelection) ? [...state.discussionSelection] : null,
        discussionRounds: state.discussionRounds || "5",
        effort: page.effort || "",
        maxCost: page.maxCost || "",
        scroll: page.scroll || null
    });
}


/*
| Puts the project's stash (or a fresh start) into the store and returns
| what the page and the next snapshot still have to apply: the page
| fields, and the opened/closed blocks (a snapshot resets the run, so
| they are merged in after it).
*/
export function restoreView(state, projectId) {

    const key = viewKey(projectId);
    const saved = memory.get(key) || null;

    state.attachments = saved ? saved.attachments : [];
    state.attachmentError = saved ? saved.attachmentError : null;
    state.editingQueueItem = saved ? saved.editingQueueItem : null;
    state.composerPlanMode = saved ? saved.composerPlanMode : false;
    state.discussionDraft = saved ? saved.discussionDraft : "";
    state.discussionSelection = saved ? saved.discussionSelection : null;
    state.discussionRounds = saved ? saved.discussionRounds : "5";

    state.pendingView = {
        key,
        openExecutionKeys: saved ? saved.openExecutionKeys : new Set(),
        closedExecutionKeys: saved ? saved.closedExecutionKeys : new Set(),
        scroll: saved ? saved.scroll : null
    };

    return {
        effort: saved ? saved.effort : "",
        maxCost: saved ? saved.maxCost : "",
        scroll: saved ? saved.scroll : null
    };
}


/*
| A snapshot for the project the page just switched to: the blocks the
| operator had opened or closed there come back on top of the replayed run.
| Returns the scroll position still to apply, or null.
*/
export function applyPendingView(state) {

    const pending = state.pendingView;

    if (!pending || pending.key !== viewKey(state.currentProjectId)) {
        return null;
    }

    for (const key of pending.openExecutionKeys) {
        state.openExecutionKeys.add(key);
        state.closedExecutionKeys.delete(key);
    }

    for (const key of pending.closedExecutionKeys) {
        state.closedExecutionKeys.add(key);
        state.openExecutionKeys.delete(key);
    }

    state.pendingView = null;

    return pending.scroll;
}


/*
| A message sent from a project the operator has since left was accepted:
| its attachments and plan mode belong to that send, so the stash forgets
| them. Returns false when there is no stash (the project is on screen).
*/
export function clearStashedComposer(projectId, submitted) {

    const saved = memory.get(viewKey(projectId));

    if (!saved) {
        return false;
    }

    if (saved.attachments === submitted.attachments) {
        saved.attachments = saved.attachments.filter(item => !submitted.attachmentIds.has(item.id));
        if (!saved.attachments.length) saved.attachmentError = null;
    }
    if (saved.composerPlanMode === submitted.planMode) saved.composerPlanMode = false;

    return true;
}


/* tests: a fresh page */
export function forgetViews() {

    memory.clear();
}
