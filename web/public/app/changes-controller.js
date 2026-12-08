/*
|--------------------------------------------------------------------------
| Changes
|--------------------------------------------------------------------------
|
| The Changes dialog: the tasks recorded under refs/structured-ai/runs and,
| for the chosen one, every file it changed with its own diff. Each file
| can be accepted (kept, recorded on the server), made pending again, or
| rejected: POST /api/snapshots/:run/revert with that path puts it back
| as it was before the task. A file changed again since the task answers
| 409 with the conflict, and is overwritten only when the operator presses
| "Reject anyway".
|
| openTaskChanges(runId) opens on that task (the chat's "N files changed"
| chip); without one it opens on the newest.
*/

import { state, touch } from "./store.js";
import { mountInModal } from "./dom.js";
import { apiRequest, confirmDialog } from "./operator-api.js";
import { ChangesBody, createChangesState } from "./changes-view.js";
import { openFileIn } from "./files-controller.js";


function changes() {

    if (!state.changesView) state.changesView = createChangesState();

    return state.changesView;
}


const projectQuery = () =>
    state.currentProjectId ? `?projectId=${encodeURIComponent(state.currentProjectId)}` : "";

const projectBody = () =>
    state.currentProjectId ? { projectId: state.currentProjectId } : {};

const runUrl = (runId, tail = "") => `/api/snapshots/${encodeURIComponent(runId)}${tail}`;

const redraw = () => touch("quality");


/* the decisions the server answered, written onto the files on screen */
function applyDecisions(reviews) {

    const view = changes();

    for (const file of view.diff?.files || []) {
        file.decision = reviews?.[file.path] || "pending";
    }
}


async function reloadDiff() {

    const view = changes();

    if (!view.selected) return;

    const result = await apiRequest(`${runUrl(view.selected)}${projectQuery()}`);

    if (result.ok) view.diff = result.payload;
    else view.error = result.error;
}


function setBusy(paths, on) {

    const view = changes();

    for (const item of paths) {
        if (on) view.busy.add(item);
        else view.busy.delete(item);
    }

    redraw();
}


const actions = {

    async refresh(preferred = null) {

        const view = changes();

        view.loading = true;
        view.error = null;
        redraw();

        const result = await apiRequest(`/api/snapshots${projectQuery()}`);

        view.loading = false;
        view.runs = result.ok ? result.payload.runs || [] : [];
        view.root = result.ok ? result.payload.root || null : null;
        view.enabled = result.ok ? result.payload.enabled !== false : null;
        view.error = result.ok ? null : result.error;
        /* UI-2.6: a folder without a repository gets the create action,
           not a dead list */
        view.gitReady = result.ok ? result.payload.git !== false : result.payload?.code === "NOT_A_REPOSITORY" ? false : null;
        redraw();

        const target = view.runs.find(run => run.run_id === preferred)?.run_id || view.runs[0]?.run_id || null;

        if (target) await actions.select(target);
    },

    async select(runId) {

        const view = changes();

        view.selected = runId;
        view.diff = null;
        view.diffLoading = true;
        view.open = new Set();
        view.conflicts = new Map();
        view.notice = null;
        view.error = null;
        view.filter = "all";
        redraw();

        const result = await apiRequest(`${runUrl(runId)}${projectQuery()}`);

        /* a newer choice won meanwhile */
        if (view.selected !== runId) return;

        view.diffLoading = false;
        view.diff = result.ok ? result.payload : null;
        view.error = result.ok ? null : result.error;

        /* one file: its diff is what the operator came for */
        if (view.diff && view.diff.files.length === 1) view.open.add(view.diff.files[0].path);

        redraw();
    },

    filter(name) {

        changes().filter = name;
        redraw();
    },

    toggleDiff(filePath) {

        const view = changes();

        if (view.open.has(filePath)) view.open.delete(filePath);
        else view.open.add(filePath);

        redraw();
    },

    async decide(paths, decision) {

        const view = changes();

        if (!view.selected || paths.length === 0) return false;

        setBusy(paths, true);

        const result = await apiRequest(runUrl(view.selected, "/decision"), { json: { ...projectBody(), paths, decision } });

        setBusy(paths, false);

        if (!result.ok) {
            view.error = result.error;
            redraw();
            return false;
        }

        applyDecisions(result.payload.reviews);
        view.notice = decision === "accepted"
            ? `Accepted ${paths.length === 1 ? paths[0] : `${paths.length} files`}.`
            : `${paths.length === 1 ? paths[0] : `${paths.length} files`} pending again.`;
        redraw();

        return true;
    },

    accept(paths) {
        return actions.decide(paths, "accepted");
    },

    /* UI-2.6: the empty view's "create repository"; afterwards the list
       loads by itself */
    async initGit() {

        const view = changes();

        view.gitCreating = true;
        view.error = null;
        redraw();

        const result = await apiRequest("/api/snapshots/git-init", { json: projectBody() });

        view.gitCreating = false;

        if (!result.ok) {
            view.error = result.error;
            redraw();
            return false;
        }

        await actions.refresh();

        return true;
    },

    undecide(paths) {
        return actions.decide(paths, "pending");
    },

    async reject(paths, force = false) {

        const view = changes();

        if (!view.selected || paths.length === 0) return false;

        if (paths.length > 1 && !force) {
            const sure = await confirmDialog(`Put ${paths.length} files back as they were before this task?`, {
                title: "Reject changes",
                confirmLabel: "Reject",
                confirmClass: "danger"
            });
            if (!sure) return false;
        }

        setBusy(paths, true);

        const result = await apiRequest(runUrl(view.selected, "/revert"), { json: { ...projectBody(), paths, force } });

        setBusy(paths, false);

        if (result.status === 409 && Array.isArray(result.payload?.conflicts)) {
            for (const item of result.payload.conflicts) view.conflicts.set(item, true);
            view.notice = null;
            redraw();
            return false;
        }

        if (!result.ok) {
            view.error = result.error;
            redraw();
            return false;
        }

        for (const item of paths) view.conflicts.delete(item);

        const { restored = [], removed = [] } = result.payload;
        view.notice = `Rejected: ${restored.length} restored, ${removed.length} removed.`;

        await reloadDiff();
        redraw();

        return true;
    },

    async openFile(filePath) {

        await openFileIn(state.currentProjectId || "", filePath);
    }
};


let handle = null;


export function openTaskChanges(runId = null) {

    const preferred = typeof runId === "string" ? runId : null;

    if (handle && handle.isOpen()) {
        void actions.refresh(preferred);
        return handle;
    }

    let dispose = () => {};

    handle = Modal.open({
        title: "Changes",
        subtitle: "What each task changed: review it file by file",
        size: "large",
        className: "changes-modal",
        onClose: () => {
            dispose();
            handle = null;
        }
    });

    const view = changes();
    view.selected = null;
    view.diff = null;
    view.notice = null;
    view.conflicts = new Map();

    dispose = mountInModal(handle, () => ChangesBody({ view: changes(), actions }), ["quality", "projects"], {}, "quality-modal changes-view");

    void actions.refresh(preferred);

    return handle;
}


export const changesActions = actions;
