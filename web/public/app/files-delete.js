import { apiRequest, confirmDialog, query } from "./operator-api.js";

function affects(path, file) {
    return file && (file.path === path || file.path.startsWith(`${path}/`));
}

// Capture what the menu was opened on, not the visible project at confirmation time.
export function projectDelete(entry, ui, { confirm: confirmDeletion = confirmDialog, send = apiRequest } = {}) {
    const target = ui.files();
    const { projectId, listing } = target;
    const { path, type, mtime_ms: stamp, deletionRevision } = entry;
    const current = () => ui.active() && ui.files() === target && !target.loading && target.projectId === projectId && target.listing === listing;
    const reports = message => { target.error = message; ui.changed(); return false; };
    const dirty = () => affects(path, target.open) && ui.isDirty(target);
    return async () => {
        if (!current()) return false;
        if (!listing?.entries?.includes(entry) || !Number.isSafeInteger(stamp) || typeof deletionRevision !== "string" || !/^[a-f0-9]{64}(?![\s\S])/.test(deletionRevision)) {
            return reports("Refresh this folder before deleting anything.");
        }
        if (dirty()) return reports("Save or discard the open draft before deleting its file or folder.");
        const name = ui.projectName(projectId);
        const item = type === "directory" ? `folder ${path} and everything inside it` : `file ${path}`;
        const project = projectId ? `project ${name ? `${name} (${projectId})` : projectId}` : "the default workspace";
        const approved = await confirmDeletion(`Permanently delete ${item} from ${project}?\nConsole deletion does not move files to Trash.`, {
            title: "Delete from Console Files", confirmLabel: "Permanently delete", confirmClass: "danger", failClosed: true
        });
        if (!approved || !current()) return false;
        if (dirty()) return reports("Your draft changed. Save or discard it before deleting this item.");
        const open = target.open;
        const draft = open?.draft;
        const result = await send(`/api/files${query({ projectId, path, recursive: type === "directory" ? "1" : undefined,
            expected_mtime_ms: stamp, expected_type: type, expected_delete_revision: deletionRevision })}`, { method: "DELETE", redirect: "error" });
        if (!current()) return result.ok;
        if (!result.ok) return reports(result.error);
        if (affects(path, target.open)) {
            // A late draft stays available; never silently discard new input.
            if (target.open !== open || target.open.draft !== draft) {
                await ui.refresh();
                target.error = "The on-disk file was deleted. Your open draft is still here; copy it before closing the editor.";
                ui.changed();
                return true;
            }
            target.open = null;
            ui.closeEditor();
        }
        await ui.refresh();
        return true;
    };
}
