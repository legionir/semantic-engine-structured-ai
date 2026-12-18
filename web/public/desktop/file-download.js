import { fileBytes } from "./file-bytes.js";

const DOWNLOAD_LIMIT = 4 * 1024 * 1024;

const staleCodes = new Set(["STORAGE_CHANGED", "STORAGE_NOT_FOUND"]);

// Keep one in-memory copy at most for this selection. The final click is a
// normal browser download, so no credential or project path is in its URL.
export function isListedFileStale(error) { return staleCodes.has(error?.code); }

export function fileDownload(parent, projectId, row, signal, refreshFolder, pending = false) {
    const note = document.createElement("p");
    note.className = "os-download-note";
    note.setAttribute("role", "status");
    if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > DOWNLOAD_LIMIT) {
        note.textContent = "Desktop downloads are limited to 4 MiB per file. Use the full Files manager in Console for larger files.";
        parent.append(note);
        return;
    }
    const refresh = () => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Refresh folder";
        button.onclick = () => { if (!signal.aborted) refreshFolder(); };
        parent.append(button);
        return button;
    };
    if (!row.revision) {
        note.textContent = "This listing has no file revision. Refresh the folder before preparing a copy.";
        parent.append(note);
        refresh();
        return;
    }
    const prepare = document.createElement("button");
    prepare.type = "button";
    prepare.textContent = "Prepare download";
    const save = document.createElement("a");
    save.textContent = "Save file copy";
    save.hidden = true;
    parent.append(prepare, save, note);
    let busy = false, stale = false, copyUrl, previewSha256, previewKind;
    if (pending) prepare.setAttribute("aria-disabled", "true");
    function finishPreview(checksum, kind) {
        if (stale || signal.aborted) return;
        previewSha256 = checksum;
        previewKind = kind;
        pending = false;
        prepare.removeAttribute("aria-disabled");
    }
    function clearCopy() {
        if (copyUrl) URL.revokeObjectURL(copyUrl);
        copyUrl = null;
        save.hidden = true;
        save.removeAttribute("href");
    }
    function markStale() {
        if (stale || signal.aborted) return;
        stale = true;
        const focused = [prepare, save].includes(document.activeElement);
        clearCopy();
        prepare.removeAttribute("aria-disabled");
        prepare.hidden = true;
        note.textContent = "Download unavailable. The listed file changed or is gone. Refresh this folder and select the file again.";
        const button = refresh();
        if (focused) button.focus();
    }
    signal.addEventListener("abort", clearCopy, { once: true });
    prepare.onclick = async () => {
        if (busy || pending || stale || signal.aborted) return;
        busy = true;
        prepare.setAttribute("aria-disabled", "true");
        note.textContent = "Preparing download…";
        try {
            const bytes = await fileBytes(projectId, row.path, DOWNLOAD_LIMIT, signal, row.revision, previewSha256);
            if (stale || signal.aborted) return;
            copyUrl = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
            save.href = copyUrl;
            save.download = row.name;
            save.hidden = false;
            if (document.activeElement === prepare) save.focus();
            prepare.hidden = true;
            note.textContent = `File copy ready: ${row.name}. ${previewSha256 ? `Matches the ${previewKind} preview file. ` : ""}Select Save file copy to download it.`;
        } catch (error) {
            if (stale || signal.aborted) return;
            if (isListedFileStale(error)) { markStale(); return; }
            prepare.removeAttribute("aria-disabled");
            note.textContent = "Download unavailable. The file may have exceeded 4 MiB or lost access. Try again or use the full Files manager in Console.";
            busy = false;
        }
    };
    return { markStale, finishPreview };
}
