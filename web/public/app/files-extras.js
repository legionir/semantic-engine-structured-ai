/*
|--------------------------------------------------------------------------
| Files: the composer link, dialog and download
|--------------------------------------------------------------------------
|
|   insertMention   "@path " into the composer at its caret (at the end
|                   when the box is not focused), spaced from the words
|                   around it; the box's input event saves the draft
|   copyText        the clipboard, false where the browser refuses it
|   openWithFooter  a dialog whose body and footer (and, optionally, a
|                   part of its header) are drawn from the store (the Files
|                   dialog, the file dialog)
*/

import { mount, mountInModal } from "./dom.js";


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


/* a GET the browser downloads: an anchor click, nothing navigates away */
export function triggerDownload(url) {

    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "";
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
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
