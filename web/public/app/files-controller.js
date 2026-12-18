/*
|--------------------------------------------------------------------------
| Files
|--------------------------------------------------------------------------
|
| The file manager's actions. Every change goes through /api/files and the
| listing is re-read from the server afterwards, so the panel never shows
| a file the server did not confirm. A save sends the mtime the editor
| loaded; when the file changed on disk meanwhile the operator chooses
| between overwriting and reloading. Unsaved edits are never discarded
| without a confirmation. Uploads are in files-upload.js.
|
| @ on a row, and Add to message in the file dialog, put "@path " into the
| composer at its caret (the runtime reads every @path into the message);
| Add to message also closes the dialogs, so a phone is back at the chat.
*/

import { state, touch } from "./store.js";
import { createFilesState, downloadUrl, FileEditorBody, FileEditorFooter, fileEditorSubtitle, fileEditorTitle, FilesBody, FilesFooter, FilesHead, isDirty } from "./files-view.js";
import { apiRequest, confirmDialog, promptDialog, query } from "./operator-api.js";
import { copyText, insertMention, openWithFooter } from "./files-extras.js";
import { openEntryMenu } from "./files-transfer.js";
import { uploadFiles } from "./files-upload.js";
import { diskText, textFormat } from "./files-text-format.js";


function files() {

    if (!state.files) state.files = createFilesState();

    return state.files;
}


/* a GET the browser downloads: an anchor click, nothing navigates away */
function triggerDownload(url) {

    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "";
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
}


function changed() {
    const target = files();
    if (state.fileEditorModal && state.fileEditorModal.isOpen()) {
        if (target.open) state.fileEditorModal.setTitle(fileEditorTitle(target));
        state.fileEditorModal.setSubtitle(fileEditorSubtitle(target));
    }
    touch("files");
}


function ask(message, initial = "", title = "Files") {
    return promptDialog(message, initial, { title });
}


function confirmed(message, confirmLabel = "Confirm", confirmClass = "") {
    return confirmDialog(message, { title: "Files", confirmLabel, confirmClass });
}


function scoped(extra = {}, projectId = files().projectId) {
    return projectId ? { ...extra, projectId } : extra;
}


function join(dir, name) {
    return dir === "." || dir === "" ? name : `${dir}/${name}`;
}


function validName(name) {
    return typeof name === "string" && name.trim() !== "" && !name.includes("\0");
}


let listingRequest = 0;
let fileRequest = 0;
let fileIntent = 0;
const writes = new Set();

export async function listDirectory(dirPath = files().path) {

    const target = files();
    const project = target.projectId;
    const request = ++listingRequest;
    target.loading = true;
    target.notice = "";
    changed();

    const result = await apiRequest(`/api/files${query(scoped({ path: dirPath }, project))}`);
    if (request !== listingRequest || files() !== target || target.projectId !== project) return false;

    target.loading = false;

    if (!result.ok) {
        target.error = result.error;
        changed();
        return false;
    }

    target.listing = result.payload;
    target.path = result.payload.path;
    target.error = null;
    changed();

    return true;
}


async function loadFile(filePath) {

    const target = files();
    const project = target.projectId;
    const request = ++fileRequest;
    const intent = fileIntent;
    const previous = target.open;
    const draft = previous?.draft;
    target.fileLoading = true;
    changed();

    const result = await apiRequest(`/api/files/content${query(scoped({ path: filePath, encoding: "utf8-strict" }, project))}`);
    if (request !== fileRequest || intent !== fileIntent || files() !== target || target.projectId !== project) return false;

    target.fileLoading = false;
    if (target.open !== previous || previous?.draft !== draft) {
        target.error = "The buffer changed while the file was loading. Open the file again after saving or discarding the edits.";
        changed();
        return false;
    }

    if (!result.ok) {
        target.error = result.error;
        changed();
        return false;
    }

    const file = { ...result.payload, ...textFormat(result.payload.content) };
    target.mode = "view";
    target.open = {
        ...file,
        draft: file.content ?? "",
        saving: false,
        error: null,
        message: ""
    };
    target.editorKey++;
    target.error = null;
    changed();

    return true;
}


const actions = {

    mode(next) {
        files().mode = next === "edit" ? "edit" : "view";
        changed();
    },

    async copyPath(filePath) {
        const copied = await copyText(filePath);
        if (files().open) files().open.message = copied ? `Copied ${filePath}` : `Copy did not work here; the path is ${filePath}`;
        changed();
        return copied;
    },

    /* the folder on screen (or a folder's ⋯) as a zip attachment */
    downloadZip(entry) {
        const target = files();
        const current = entry?.path ?? target.listing?.path ?? target.path;
        triggerDownload(downloadUrl(target, current, { archive: true }));
    },

    /* "@path " into the composer at its caret; `leave` closes the dialogs */
    mention(filePath, { leave = false } = {}) {
        const inserted = insertMention(filePath);
        if (inserted && leave) {
            state.fileEditorModal?.close("mention");
            state.filesModal?.close("mention");
            setTimeout(() => document.getElementById("task")?.focus?.(), 0);
            return true;
        }
        files().notice = inserted ? `Added @${filePath} to the message.` : "There is no message box to add the path to.";
        changed();
        return inserted;
    },

    async navigate(dirPath) {
        files().filter = "";
        return listDirectory(dirPath);
    },

    refresh() {
        return listDirectory(files().path);
    },

    filter(value) {
        files().filter = String(value ?? "");
        touch("files");
    },

    async openFile(filePath) {
        const target = files();
        const project = target.projectId;
        const intent = ++fileIntent;
        if (target.open?.path === filePath) {
            target.fileLoading = false;
            if (!isDirty(target)) target.mode = "view";
            openFileEditorModal(filePath);
            changed();
            return true;
        }
        if (isDirty(target) && !(await confirmed(`Discard the unsaved changes to ${target.open.path}?`, "Discard"))) return false;
        if (intent !== fileIntent || target !== files() || project !== target.projectId) return false;
        const editor = openFileEditorModal(filePath);
        const ok = await loadFile(filePath);
        if (!ok && intent === fileIntent && state.fileEditorModal === editor && !target.open) editor.close("error");
        return ok;
    },

    async closeFile() {
        const target = files();
        const intent = ++fileIntent;
        const file = target.open;
        if (isDirty(target) && !(await confirmed(`Discard the unsaved changes to ${file.path}?`, "Discard"))) return false;
        if (intent !== fileIntent || target !== files() || file !== target.open) return false;
        target.open = null;
        state.fileEditorModal?.close("close");
        changed();
        return true;
    },

    edit(text) {
        const file = files().open;
        if (!file) return;
        const wasDirty = file.draft !== file.content;
        file.draft = text;
        file.message = "";
        if (wasDirty !== (file.draft !== file.content)) changed();
    },

    async save() {
        const target = files();
        const file = target.open;
        if (!file || file.content === null || file.mixedLineEndings || file.saving) return false;
        const { path, draft, mtime_ms } = file;
        const project = target.projectId;
        const key = JSON.stringify([project || "", path]);
        if (writes.has(key)) return false;
        const current = () => files() === target && target.projectId === project && target.open === file && file.path === path;
        const write = force => apiRequest("/api/files/content", {
            method: "PUT",
            json: scoped({ path, content: diskText(file, draft), expected_mtime_ms: force ? undefined : mtime_ms }, project)
        });
        writes.add(key);
        file.saving = true;
        file.error = null;
        changed();
        try {
            let result = await write(false);
            if (!current()) return result.ok;
            if (result.status === 409) {
                const overwrite = await confirmed(`${path} changed on disk. Save the originally submitted text over it?`, "Overwrite", "danger");
                if (!current()) return false;
                if (!overwrite || file.draft !== draft) {
                    file.error = "Not saved: the file changed on disk, or your draft changed during confirmation. Use Save again or Reload from disk.";
                    return false;
                }
                result = await write(true);
                if (!current()) return result.ok;
            }
            if (!result.ok) {
                file.error = result.error;
                return false;
            }
            Object.assign(file, result.payload.entry, { content: draft, message: file.draft === draft ? "Saved." : "Previous version saved. New edits are unsaved." });
            await listDirectory(target.path);
            return true;
        } finally {
            writes.delete(key);
            file.saving = false;
            if (current()) changed();
        }
    },

    revert() {
        const target = files();
        if (!target.open) return;
        target.open.draft = target.open.content ?? "";
        target.open.error = null;
        target.editorKey++;
        changed();
    },

    async reload() {
        const target = files();
        const file = target.open;
        const intent = ++fileIntent;
        if (!file || file.saving) return false;
        if (isDirty(target) && !(await confirmed("Reload from disk and discard your unsaved changes?", "Reload"))) return false;
        if (intent !== fileIntent || files() !== target || target.open !== file) return false;
        return loadFile(file.path);
    },

    async create(type) {
        const target = files();
        const name = await ask(
            type === "directory" ? "New folder name (a/b/c creates the whole path):" : "New file name:",
            "",
            type === "directory" ? "New folder" : "New file"
        );
        if (!validName(name)) return false;
        const filePath = join(target.listing?.path || target.path, name.trim());
        const result = await apiRequest("/api/files", { json: scoped({ path: filePath, type }) });
        if (!result.ok) {
            target.error = result.error;
            changed();
            return false;
        }
        await listDirectory(target.path);
        if (type === "file") await actions.openFile(result.payload.entry.path);
        return true;
    },

    dragging(on) {
        const target = files();
        if (target.dragging === Boolean(on)) return;
        target.dragging = Boolean(on);
        touch("files");
    },

    /* each file's raw bytes, one at a time (files-upload.js) */
    upload(list) {
        return uploadFiles(list, { files, changed, confirmed, scoped, join, validName, refresh: listDirectory });
    },

    async rename(entry) {
        const next = await ask(`Rename or move ${entry.path} to (relative to the root):`, entry.path, "Rename");
        if (!validName(next) || next.trim() === entry.path) return false;
        return actions.moveTo(entry, next.trim());
    },

    /* ⋯ on a row: rename, move, copy, extract, absolute path, delete (files-transfer.js) */
    more(entry) {
        const target = files();
        return openEntryMenu(entry, {
            dir: target.listing?.path || target.path,
            scoped,
            rename: () => actions.rename(entry),
            remove: () => actions.remove(entry),
            download: item => actions.downloadZip(item),
            root: target.listing?.root || "",
            copied: (full, ok) => { target.notice = ok ? `Copied ${full}` : `Copy did not work here; the path is ${full}`; changed(); },
            move: (item, to) => actions.moveTo(item, to),
            refresh: () => listDirectory(target.path),
            fail: message => {
                target.error = message;
                changed();
            }
        });
    },

    async moveTo(entry, to) {
        const target = files();
        const result = await apiRequest("/api/files/rename", { json: scoped({ from: entry.path, to }) });
        if (!result.ok) {
            target.error = result.error;
            changed();
            return false;
        }
        if (target.open && (target.open.path === entry.path || target.open.path.startsWith(`${entry.path}/`))) {
            target.open.path = result.payload.entry.path + target.open.path.slice(entry.path.length);
            target.open.name = target.open.path.split("/").pop();
        }
        await listDirectory(target.path);
        return true;
    },

    async remove(entry) {
        const target = files();
        const isDir = entry.type === "directory";
        if (!(await confirmed(isDir ? `Delete the folder ${entry.path} and everything in it?` : `Delete ${entry.path}?`, "Delete", "danger"))) return false;
        const result = await apiRequest(`/api/files${query(scoped({ path: entry.path, recursive: isDir ? "1" : undefined }))}`, { method: "DELETE" });
        if (!result.ok) {
            target.error = result.error;
            changed();
            return false;
        }
        if (target.open && (target.open.path === entry.path || target.open.path.startsWith(`${entry.path}/`))) {
            target.open = null;
            state.fileEditorModal?.close("deleted");
        }
        await listDirectory(target.path);
        return true;
    }
};


/* a file of a given root, from outside the Files dialog (Changes → Open) */
export async function openFileIn(projectId, filePath) {

    const target = files();

    if ((target.projectId || "") !== (projectId || "")) {
        const intent = ++fileIntent;
        if (isDirty(target) && !(await confirmed("Discard the unsaved changes?", "Discard"))) return false;
        if (intent !== fileIntent || target !== files()) return false;
        target.fileLoading = false;
        target.projectId = projectId || "";
        target.open = null;
        target.path = ".";
        target.listing = null;
    }

    return actions.openFile(filePath);
}


function openFileEditorModal(filePath) {

    if (state.fileEditorModal && state.fileEditorModal.isOpen()) {
        state.fileEditorModal.setTitle(filePath.split("/").pop() || filePath);
        state.fileEditorModal.setSubtitle(fileEditorSubtitle(files()));
        return state.fileEditorModal;
    }

    const handle = openWithFooter({
        title: filePath.split("/").pop() || filePath,
        subtitle: fileEditorSubtitle(files()),
        className: "file-editor-modal",
        contentClass: "file-editor-modal-content",
        footerClass: "files-editor-actions",
        regions: ["files"],
        Body: () => FileEditorBody({ files: state.files, actions }),
        Footer: () => FileEditorFooter({ files: state.files, actions }),
        /* plan U2: ✕, Escape or a tab switch asks before unsaved text goes */
        beforeClose: () => !isDirty(files()) || confirmed(`Discard the unsaved changes to ${files().open.path}?`, "Discard")
            .then(ok => { if (ok) { files().open = null; changed(); } return ok; }),
        onClose: () => { fileRequest++; fileIntent++; files().fileLoading = false; state.fileEditorModal = null; }
    });

    state.fileEditorModal = handle;

    return handle;
}


// Open a folder handed off from Desktop only after the existing Files API
// confirms that exact folder in the current project. Never fall back to root.
export async function openFolderIn(projectId, folder) {
    const target = files();
    const editor = fileIntent;
    const canOpen = () => projectId === state.currentProjectId && !state.filesModal?.isOpen() && !state.fileEditorModal?.isOpen() &&
        fileIntent === editor && files() === target && !isDirty(target) && !target.upload?.active;
    if (!canOpen()) return false;
    const intent = ++listingRequest;
    const result = await apiRequest(`/api/files${query({ projectId, path: folder })}`, {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000)
    });
    if (!canOpen() || intent !== listingRequest || !result.ok || result.payload?.path !== folder ||
        !Array.isArray(result.payload.entries)) return false;
    Object.assign(target, { projectId, path: folder, listing: result.payload, open: null, filter: "",
        loading: false, fileLoading: false, error: null, notice: "", upload: null, dragging: false });
    showFiles();
    return true;
}

export async function openFiles() {
    if (state.filesModal?.isOpen()) return state.filesModal;
    const target = files();
    if (/* Files opens in the visible project, unless a buffer has unsaved changes */ !isDirty(target) && (target.projectId || "") !== (state.currentProjectId || "")) Object.assign(target, { projectId: state.currentProjectId || "", open: null, path: ".", listing: null });
    const handle = showFiles();
    await listDirectory(target.path);
    return handle;
}

function showFiles() {
    const handle = openWithFooter({
        title: "Files",
        className: "files-modal",
        contentClass: "files-modal-content",
        footerClass: "files-foot",
        regions: ["files", "projects"],
        Body: () => FilesBody({ files: state.files, actions }),
        Footer: () => FilesFooter({ files: state.files, actions }),
        Head: () => FilesHead({ files: state.files, projects: state.projects }),
        onClose: () => {
            state.fileEditorModal?.close("parent");
            state.filesModal = null;
        }
    });

    state.filesModal = handle;
    return handle;
}


export const filesActions = actions;
