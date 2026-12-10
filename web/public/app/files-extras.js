/*
|--------------------------------------------------------------------------
| Files: the composer link and the root sheet
|--------------------------------------------------------------------------
|
|   insertMention   "@path " into the composer at its caret (at the end
|                   when the box is not focused), spaced from the words
|                   around it; the box's input event saves the draft
|   copyText        the clipboard, false where the browser refuses it
|   openRootSheet   the sheet the Files dialog's Switch opens: the
|                   default and every project as cards, the current one
|                   checked; choosing one closes the sheet
|   openWithFooter  a dialog whose body and footer (and, optionally, a
|                   part of its header) are drawn from the store (the Files
|                   dialog, the file dialog)
*/

import { mount, mountInModal } from "./dom.js";
import { RootSheet } from "./files-view.js";
import { openDialog } from "./dialog.js";


export function insertMention(filePath) {

    const box = document.getElementById("task");

    if (!box) return false;

    const token = `@${filePath}`;
    const value = box.value || "";
    const focused = document.activeElement === box;
    const start = focused ? box.selectionStart ?? value.length : value.length;
    const end = focused ? box.selectionEnd ?? start : value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const tail = /^\s/.test(after) ? "" : " ";

    box.value = `${before}${lead}${token}${tail}${after}`;

    const caret = before.length + lead.length + token.length + tail.length;
    box.setSelectionRange?.(caret, caret);
    box.dispatchEvent(new Event("input", { bubbles: true }));

    return true;
}


export async function copyText(text) {

    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}


let sheet = null;


/* files() → the Files state, projects() → the project list, choose(id) */
export function openRootSheet({ files, projects, choose }) {

    if (sheet && sheet.isOpen()) return sheet;

    let dispose = () => {};

    const handle = openDialog({
        title: "Projects",
        subtitle: "Browse another project's files",
        size: "small",
        className: "root-sheet-modal",
        onClose: () => {
            dispose();
            if (sheet === handle) sheet = null;
        }
    });

    sheet = handle;
    dispose = mountInModal(
        handle,
        () => RootSheet({
            files: files(),
            projects: projects(),
            onChoose: projectId => {
                handle.close("chosen");
                void choose(projectId);
            }
        }),
        ["files", "projects"],
        {},
        "root-sheet-content"
    );

    return handle;
}



export function openWithFooter({ title, subtitle, className, contentClass, footerClass, regions, Body, Footer, Head = null, onClose, beforeClose = null }) {

    let dispose = () => {};
    let disposeFooter = () => {};
    let disposeHead = () => {};

    const footer = document.createElement("div");
    footer.className = `modal-row ${footerClass}`;

    const handle = Modal.open({
        title,
        subtitle,
        size: "large",
        className,
        footer,
        beforeClose,
        onClose: () => {
            onClose?.();
            dispose();
            disposeFooter();
            disposeHead();
        }
    });

    /* beside the title, inside the header: drawn like the body */
    const titleSlot = Head ? handle.element.querySelector(".modal-head .modal-title") : null;
    if (titleSlot) {
        const host = document.createElement("div");
        host.className = "modal-head-extra";
        titleSlot.append(host);
        disposeHead = mount(host, Head, regions);
    }

    dispose = mountInModal(handle, Body, regions, {}, contentClass);
    disposeFooter = mount(footer, Footer, regions);

    return handle;
}
