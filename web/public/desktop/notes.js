import { OS } from "./sdk.js";

let serial = 0;
function add(parent, type, text) {
    const node = document.createElement(type);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function notesPane(pane) {
    const view = add(pane, "section");
    view.className = "os-notes";
    const label = add(view, "label", "Operator note");
    const entry = add(view, "textarea");
    entry.id = label.htmlFor = `os-private-note-${++serial}`;
    entry.maxLength = 16 * 1024;
    entry.spellcheck = false;
    const help = add(view, "p");
    help.setAttribute("role", "status");
    const actions = add(view, "div");
    actions.className = "os-note-actions";
    const save = add(actions, "button", "Save note");
    const reload = add(actions, "button", "Reload saved note");
    save.type = reload.type = "button";
    let snapshot = null;
    let busy = false;
    let conflict = false;
    const dirty = () => snapshot !== null && entry.value !== snapshot.text.replace(/\r\n?/g, "\n");
    const leave = event => { if (dirty()) { event.preventDefault(); event.returnValue = true; } };
    function controls() {
        entry.disabled = busy || snapshot === null;
        save.disabled = busy || !dirty() || conflict;
        reload.disabled = busy;
        reload.textContent = dirty() ? "Discard draft and reload" : "Reload saved note";
        if (dirty()) window.addEventListener("beforeunload", leave);
        else window.removeEventListener("beforeunload", leave);
    }
    async function load() {
        busy = true;
        help.textContent = "Loading note…";
        controls();
        try {
            snapshot = await OS.notes.read();
            entry.value = snapshot.text;
            conflict = false;
            help.textContent = "Saved in this console's Agent OS store.";
        } catch {
            help.textContent = "Couldn’t load the saved note.";
        } finally {
            busy = false;
            controls();
        }
    }
    reload.addEventListener("click", load);
    entry.addEventListener("input", () => {
        if (!conflict) help.textContent = dirty() ? "Unsaved changes" : "No unsaved changes";
        controls();
    });
    save.addEventListener("click", async () => {
        if (!dirty() || busy || conflict) return;
        const text = entry.value;
        if (new TextEncoder().encode(text).length > 16 * 1024) {
            help.textContent = "The note is longer than 16 KiB. Shorten it before saving.";
            return;
        }
        busy = true;
        help.textContent = "Saving note…";
        controls();
        try {
            snapshot = await OS.notes.save(snapshot.revision, text);
            entry.value = snapshot.text;
            help.textContent = "Saved.";
        } catch (error) {
            conflict = error.code === "OS_NOTES_CONFLICT";
            help.textContent = conflict
                ? "Another session saved a change. Your draft is still here. Copy it before reloading."
                : "Couldn’t confirm the save. Your draft is still here.";
        } finally {
            busy = false;
            controls();
        }
    });
    load();
    return {
        canClose: () => !(busy && dirty()) && (!dirty() || window.confirm("Close Notes without saving your changes?")),
        dispose: () => window.removeEventListener("beforeunload", leave)
    };
}
