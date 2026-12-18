import { OS } from "./sdk.js";

function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function appStoragePane(parent, openNotes) {
    const details = add(parent, "details");
    details.className = "os-file-manager-app-data";
    add(details, "summary", "App Storage: Notes");
    add(details, "p", "Read the Notes app’s saved text. This view cannot open another app's files or a system folder.");
    const load = add(details, "button", "Read Notes storage");
    load.type = "button";
    const status = add(details, "p", "Notes is not loaded.");
    status.setAttribute("role", "status");
    const preview = add(details, "section");
    preview.setAttribute("aria-label", "Notes storage preview");
    preview.hidden = true;
    add(preview, "h3", "Notes.txt");
    const body = add(preview, "pre");
    const buttons = add(preview, "div");
    const copy = add(buttons, "a", "Download Notes.txt");
    const edit = add(buttons, "button", "Open Notes editor");
    edit.type = "button";
    edit.onclick = () => openNotes(edit);
    let active;
    let url;
    let closed = false;

    function clear() {
        active?.abort();
        active = null;
        if (url) URL.revokeObjectURL(url);
        url = null;
        copy.removeAttribute("href");
        body.textContent = "";
        load.disabled = false;
        preview.hidden = true;
        status.textContent = "Notes is not loaded.";
    }

    load.onclick = async () => {
        if (closed || !details.open || active) return;
        clear();
        const request = new AbortController();
        active = request;
        status.textContent = "Reading saved Notes…";
        load.disabled = true;
        try {
            const note = await OS.storage.app.notes(request.signal);
            if (active !== request || !details.open) return;
            body.textContent = note.text || "(Empty note)";
            url = URL.createObjectURL(new Blob([note.text], { type: "text/plain;charset=utf-8" }));
            copy.href = url;
            copy.download = note.name;
            preview.hidden = false;
            status.textContent = note.revision ? `Saved revision ${note.revision}. Only saved text is shown.` : "No note has been saved. The current document is empty.";
        } catch (error) {
            if (active !== request) return;
            status.textContent = error.status === 401 || error.status === 403 ? "This session cannot read Notes. Console admin access is required." :
                error.code === "OS_NOTES_DISABLED" ? "Notes storage is disabled on this installation." : "Notes storage could not be opened. Try again.";
        } finally {
            if (active === request) {
                active = null;
                load.disabled = false;
            }
        }
    };
    details.addEventListener("toggle", () => { if (!details.open) clear(); });
    return { clear, dispose() { closed = true; clear(); } };
}
