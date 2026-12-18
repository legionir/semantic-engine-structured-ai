import { html, mountInModal } from "./dom.js";
import { touch } from "./store.js";
import { apiRequest } from "./operator-api.js";
import { ChangesBody, createChangesState } from "./changes-view.js";

const projectPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const runPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const regions = ["quality"];
const unavailable = "Task changes are unavailable for this project.";

export function openProjectChangesPreview(projectId) {
    if (typeof projectId !== "string" || !projectPattern.test(projectId)) return false;
    const query = `?projectId=${encodeURIComponent(projectId)}&recordedOnly=1`;
    const controller = new AbortController();
    const { signal } = controller;
    const view = { ...createChangesState(), loading: true, readOnly: true };
    const redraw = () => touch(regions[0]);
    const get = pathname => apiRequest(`${pathname}${query}`, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)])
    });
    const errorMessage = result => {
        if (result.status === 401 || result.status === 403) return "An admin Console session is required to view task changes.";
        if (result.payload?.code === "SNAPSHOT_ROOT_REQUIRED") return "This project shares a Git repository. Recorded task changes are available only from a project at the repository root.";
        if (result.payload?.code === "SNAPSHOT_NOT_RECORDED") return "This task no longer has a finished recorded snapshot. Reopen this view to refresh the list.";
        return unavailable;
    };
    let selection = 0;

    const actions = {
        async select(runId) {
            if (signal.aborted || !view.runs.some(row => row.run_id === runId)) return;
            const request = ++selection;
            Object.assign(view, { selected: runId, diff: null, diffLoading: true, filter: "all", open: new Set(), error: null });
            redraw();
            const result = await get(`/api/snapshots/${encodeURIComponent(runId)}`);
            if (signal.aborted || request !== selection) return;
            view.diffLoading = false;
            if (result.ok && result.payload?.run_id === runId && Array.isArray(result.payload.files)) {
                view.diff = result.payload;
                if (view.diff.files.length === 1) view.open.add(view.diff.files[0].path);
            } else view.error = errorMessage(result);
            redraw();
        },
        filter(name) { view.filter = name; redraw(); },
        toggleDiff(file) {
            if (view.open.has(file)) view.open.delete(file);
            else view.open.add(file);
            redraw();
        }
    };

    async function load() {
        if (signal.aborted) return;
        Object.assign(view, { loading: true, error: null });
        redraw();
        const result = await get("/api/snapshots");
        if (signal.aborted) return;
        view.loading = false;
        if (!result.ok || !Array.isArray(result.payload?.runs)) {
            view.error = errorMessage(result);
            redraw();
            return;
        }
        view.runs = result.payload.runs.filter(row => typeof row?.run_id === "string" && runPattern.test(row.run_id));
        view.enabled = result.payload.enabled;
        view.gitReady = result.payload.git !== false;
        if (view.runs.length) await actions.select(view.runs[0].run_id);
        else redraw();
    }

    let dispose = () => {};
    const handle = Modal.open({ title: "Project task changes", subtitle: "Recorded Git snapshots · Read only", size: "large",
        className: "changes-modal project-changes-preview", onClose() { controller.abort(); dispose(); } });
    dispose = mountInModal(handle, () => html`
        <p class="muted">Project: <code>${projectId}</code></p>
        <${ChangesBody} view=${view} actions=${actions} />
        ${view.runs.length === 0 && view.error && !view.loading ? html`<button type="button" class="ghost" onClick=${load}>Retry task changes</button>` : null}
    `, regions, {}, "quality-modal changes-view");
    void load();
    return true;
}
