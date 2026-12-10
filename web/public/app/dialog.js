/*
|--------------------------------------------------------------------------
| Dialog: a Modal on wide screens, the shared sheet on phones (UI-2.1)
|--------------------------------------------------------------------------
|
|   openDialog({ title, subtitle, body, footer, className, onClose, ... })
|     -> the same handle Modal.open returns (setTitle, setSubtitle, setBody,
|        setFooter, close, requestClose, isOpen, element)
|
| From 640px up it is Modal.open, unchanged. Under 640px it is a bottom
| sheet (ui/sheet.js: focus trap, Escape and Back close it, swipe down,
| role=dialog named by its title). The sheet module is loaded on the first
| phone dialog (lazy.js), so it stays off the console's first paint; the
| handle exists at once and its content is drawn into the sheet when the
| module is there.
|
| A dialog the operator must not dismiss (dismissible: false) or that asks
| before closing (beforeClose) stays a Modal on phones too: the sheet's
| Back, Escape and swipe always close it.
|--------------------------------------------------------------------------
*/

import { lazy } from "./lazy.js";


let sheetApi = null;
let titleSeq = 0;
const open = new Set();


function loadSheet() {

    sheetApi = sheetApi || lazy(() => import("../ui/sheet.js"), "createSheetWhenSettled");

    return sheetApi;
}


/* the phone layout: the same width the console's CSS switches at */
export function isPhoneLayout() {

    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;

    return window.matchMedia("(max-width: 639.98px)").matches;
}


/* closes every phone dialog (the Chat tab goes back to the conversation) */
export function closeDialogSheets(reason = "tab") {

    for (const handle of [...open].reverse()) {
        if (handle.dismissible) handle.requestClose(reason);
    }
}


export function openDialogCount() {

    return open.size;
}


function asText(value) {

    const resolved = typeof value === "function" ? value() : value;

    return resolved ?? "";
}


function fill(slot, content) {

    slot.replaceChildren();

    if (content !== null && content !== undefined) {
        if (typeof content === "string") {
            const holder = document.createElement("div");
            holder.textContent = content;
            slot.append(holder);
        } else {
            slot.append(content);
        }
    }

    slot.hidden = slot.childNodes.length === 0;
}


function sheetDialog(options) {

    const { title = null, subtitle = null, body = null, footer = null, className = "", onClose = null } = options;

    const content = document.createElement("div");
    content.className = "dialog-sheet-content";

    const head = document.createElement("div");
    head.className = "dialog-sheet-head";

    const heading = document.createElement("h2");
    heading.className = "s-sheet-title";
    titleSeq += 1;
    heading.id = `dialog-sheet-title-${titleSeq}`;

    const sub = document.createElement("span");
    sub.className = "modal-subtitle";

    head.append(heading, sub);

    const bodySlot = document.createElement("div");
    bodySlot.className = "modal-body";

    const footSlot = document.createElement("div");
    footSlot.className = "modal-foot";

    content.append(head, bodySlot, footSlot);

    let sheet = null;
    let closed = false;
    let callbackRan = false;

    const runOnClose = reason => {
        if (callbackRan) return;
        callbackRan = true;
        if (typeof onClose !== "function") return;
        try {
            onClose(reason);
        } catch {
            /* a callback must not strand the console */
        }
    };

    const handle = {
        element: content,
        dismissible: true,
        get backdrop() { return content.closest(".s-sheet-backdrop"); },
        isOpen: () => !closed,

        setTitle(value) {
            heading.textContent = asText(value);
            head.hidden = heading.textContent === "" && sub.textContent === "";
            return handle;
        },

        setSubtitle(value) {
            sub.textContent = asText(value);
            sub.hidden = sub.textContent === "";
            head.hidden = heading.textContent === "" && sub.textContent === "";
            return handle;
        },

        setBody(value) { fill(bodySlot, value); return handle; },

        setFooter(value) { fill(footSlot, value); return handle; },

        requestClose(reason) {
            if (closed) return false;
            handle.close(reason);
            return true;
        },

        close(reason) {
            if (closed) return;
            closed = true;
            open.delete(handle);
            /* like Modal: the callback runs now, the sheet slides away after */
            runOnClose(reason);
            void sheet?.close();
        }
    };

    handle.setTitle(title).setSubtitle(subtitle).setBody(body).setFooter(footer);
    open.add(handle);

    const trigger = typeof document !== "undefined" ? document.activeElement : null;

    const sheetOptions = {
        content,
        trigger,
        label: heading.textContent || "Dialog",
        className: className ? `dialog-sheet ${className}` : "dialog-sheet",
        onClose: () => {
            /* Escape, Back, the backdrop or a swipe */
            if (closed) return;
            closed = true;
            open.delete(handle);
            runOnClose("dismiss");
        }
    };

    loadSheet()(sheetOptions).then(created => {
        if (closed) return;
        if (!created) {
            /* the sheet did not load: the same content as a Modal */
            closed = true;
            open.delete(handle);
            const modal = Modal.open({ ...options, title: heading.textContent, subtitle: sub.textContent, body: bodySlot.firstChild ? bodySlot : null, footer: footSlot.firstChild ? footSlot : null });
            Object.assign(handle, { close: reason => modal.close(reason), requestClose: reason => modal.requestClose(reason), isOpen: () => modal.isOpen() });
            return;
        }
        sheet = created;
        sheet.open();
        content.closest(".s-sheet")?.setAttribute("aria-labelledby", heading.id);
    });

    return handle;
}


export function openDialog(options = {}) {

    const { dismissible = true, beforeClose = null } = options;

    if (!isPhoneLayout() || !dismissible || typeof beforeClose === "function" || typeof document === "undefined") {
        return Modal.open(options);
    }

    return sheetDialog(options);
}
