import { fileBytes } from "./file-bytes.js";

const DOWNLOAD_LIMIT = 4 * 1024 * 1024;

// Keep one in-memory copy at most for this selection. The final click is a
// normal browser download, so no credential or project path is in its URL.
export function fileDownload(parent, projectId, row, signal, refreshFolder) {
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
    let busy = false;
    prepare.onclick = async () => {
        if (busy || signal.aborted) return;
        busy = true;
        prepare.setAttribute("aria-disabled", "true");
        note.textContent = "Preparing download…";
        try {
            const bytes = await fileBytes(projectId, row.path, DOWNLOAD_LIMIT, signal, row.revision);
            if (signal.aborted) return;
            const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
            signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
            save.href = url;
            save.download = row.name;
            save.hidden = false;
            if (document.activeElement === prepare) save.focus();
            prepare.hidden = true;
            note.textContent = `File copy ready: ${row.name}. Select Save file copy to download it.`;
        } catch (error) {
            if (signal.aborted) return;
            prepare.removeAttribute("aria-disabled");
            if (["STORAGE_CHANGED", "STORAGE_NOT_FOUND"].includes(error.code)) {
                note.textContent = "Download unavailable. The listed file changed or is gone. Refresh this folder and select the file again.";
                const button = refresh();
                if (document.activeElement === prepare) button.focus();
                prepare.hidden = true;
                return;
            }
            note.textContent = "Download unavailable. The file may have exceeded 4 MiB or lost access. Try again or use the full Files manager in Console.";
            busy = false;
        }
    };
}
