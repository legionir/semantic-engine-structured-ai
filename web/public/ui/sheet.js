/*
|--------------------------------------------------------------------------
| Bottom sheet (UI-0.4)
|--------------------------------------------------------------------------
|
| A mobile bottom sheet: swipe-to-dismiss with a snap point, the Android
| Back button closes it through a history entry and `popstate`, focus is
| trapped while it is open and returned to the trigger on close.
|
|     const sheet = createSheet({ title, content, trigger });
|     sheet.open();
|     await sheet.close();   // resolves once the sheet is gone and its
|                            // history entry has been popped
|
|--------------------------------------------------------------------------
*/

import { hugViewport } from "./viewport.js";
import { prefersReducedMotion } from "./motion.js";

const FOCUSABLE = [
    "a[href]", "button:not([disabled])", "input:not([disabled])",
    "select:not([disabled])", "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])"
].join(",");


/*
| Sheet history entries. A sheet pushes `{ sSheet: true }` and leaves it with
| `history.back()` (or the user's Back). Those transitions are the sheet's,
| not a page navigation, so page-wide `popstate` handlers ask
| `isSheetPopState(event)` and ignore them. `openEntries` counts sheet
| entries on top of the stack; `pendingBacks` counts `history.back()` calls
| whose popstate has not finished dispatching yet.
*/

let openEntries = 0;
let pendingBacks = 0;

/* the history.back() calls still waiting for their popstate */
const settling = new Set();
const sheetPops = new WeakSet();

/*
| Resolves once every closed sheet has left its history entry. A sheet
| opened while an earlier one's history.back() is in flight would have its
| own entry popped by that back, so a caller that opens one right after
| another closes (a menu choice that opens a dialog) waits for this first.
*/
export function whenSheetsSettled() {

    return Promise.all([...settling]).then(() => undefined);
}


/* createSheet, once the earlier sheets have settled (see whenSheetsSettled) */
export async function createSheetWhenSettled(options) {

    await whenSheetsSettled();

    return createSheet(options);
}


export function isSheetPopState(event) {
    return sheetPops.has(event) || Boolean(event?.state?.sSheet) || openEntries > 0 || pendingBacks > 0;
}

/* the overlay drawn last is the one the keyboard belongs to */
function isTopLayer(backdrop) {
    const layers = document.querySelectorAll(".s-sheet-backdrop:not([inert]), .modal-backdrop:not([inert])");
    return layers.length > 0 && layers[layers.length - 1] === backdrop;
}

export function createSheet({ title, content, trigger, onClose, label, className } = {}) {

    let panel = null;
    let backdrop = null;
    let restoreFocus = null;
    let dragStartY = null;
    let dragDelta = 0;
    let historyPushed = false;
    let closing = null;
    let disposeHug = null;

    function onKey(event) {

        /* a dialog opened above the sheet owns Escape and Tab */
        if (!backdrop || !isTopLayer(backdrop) || event.defaultPrevented) return;

        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }

        if (event.key !== "Tab" || !panel) return;

        const focusable = [...panel.querySelectorAll(FOCUSABLE)]
            .filter(el => el.offsetParent !== null || el === document.activeElement);

        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    function onPopState(event) {
        /* the popstate of an earlier sheet's history.back() is not ours */
        if (pendingBacks > 0) return;
        /* One browser Back pops one sheet, not every sheet listening. */
        const sheets = document.querySelectorAll(".s-sheet-backdrop:not([data-sheet-exiting])");
        if (sheets[sheets.length - 1] !== backdrop) return;
        sheetPops.add(event);
        if (historyPushed) openEntries = Math.max(0, openEntries - 1);
        historyPushed = false;
        close({ fromBack: true });
    }

    function dragStart(event) {
        dragStartY = event.clientY;
        dragDelta = 0;
        panel.style.transition = "none";
        panel.setPointerCapture?.(event.pointerId);
    }

    function dragMove(event) {
        if (dragStartY === null) return;
        dragDelta = Math.max(0, event.clientY - dragStartY);
        panel.style.transform = `translateY(${dragDelta}px)`;
    }

    function dragEnd() {
        if (dragStartY === null) return;
        panel.style.transition = "";
        const threshold = Math.max(80, panel.offsetHeight * 0.25);
        panel.style.transform = "";
        dragStartY = null;
        if (dragDelta >= threshold) close();
    }

    function build() {

        backdrop = document.createElement("div");
        backdrop.className = "s-sheet-backdrop";
        /* only a press that starts on the backdrop itself closes: a click
           inside the sheet bubbles up through the panel and must not */
        backdrop.addEventListener("click", event => {
            if (event.target === backdrop) close();
        });

        panel = document.createElement("div");
        panel.className = className ? `s-sheet ${className}` : "s-sheet";
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        if (label) panel.setAttribute("aria-label", label);
        panel.tabIndex = -1;

        const handle = document.createElement("div");
        handle.className = "s-sheet-handle";
        handle.addEventListener("pointerdown", dragStart);
        handle.addEventListener("pointermove", dragMove);
        handle.addEventListener("pointerup", dragEnd);
        handle.addEventListener("pointercancel", dragEnd);
        panel.append(handle);

        if (title) {
            const heading = document.createElement("h2");
            heading.className = "s-sheet-title";
            heading.textContent = title;
            panel.append(heading);
        }

        const body = document.createElement("div");
        body.className = "s-sheet-body";

        if (content) body.append(content);
        panel.append(body);

        backdrop.append(panel);
    }

    function open() {

        if (panel) return;

        closing = null;
        restoreFocus = trigger || document.activeElement;

        build();
        document.body.append(backdrop);
        /* S2-6: keep the sheet above the on-screen keyboard */
        if (disposeHug) disposeHug();
        disposeHug = hugViewport(panel);

        if (typeof history.pushState === "function") {
            history.pushState({ sSheet: true }, "");
            historyPushed = true;
            openEntries += 1;
        }

        window.addEventListener("popstate", onPopState, true);
        document.addEventListener("keydown", onKey);

        const focusable = panel.querySelector(FOCUSABLE);
        (focusable || panel).focus();
    }

    /*
    | Resolves once the sheet is gone (onClose has run, focus is back) and,
    | when it left its history entry with history.back(), once that back's
    | popstate has reached every listener. A caller that navigates or opens
    | another sheet right after closing awaits it, so its own history entry
    | is not the one the late popstate pops.
    */
    function close({ fromBack = false } = {}) {

        if (closing) return closing;
        if (!panel) return Promise.resolve();

        let backSettled = Promise.resolve();

        window.removeEventListener("popstate", onPopState, true);
        document.removeEventListener("keydown", onKey);
        const ownedFocus = isTopLayer(backdrop);
        backdrop.setAttribute("data-sheet-exiting", "");
        backdrop.setAttribute("inert", "");
        backdrop.setAttribute("aria-hidden", "true");
        const focusTarget = restoreFocus;
        if (ownedFocus && focusTarget?.isConnected) queueMicrotask(() => {
            const foreground = document.querySelectorAll(".s-sheet-backdrop:not([inert]), .modal-backdrop:not([inert])");
            const top = foreground[foreground.length - 1];
            if (!top || top.contains(focusTarget)) focusTarget.focus();
        });

        if (historyPushed) {
            openEntries = Math.max(0, openEntries - 1);
            if (!fromBack && typeof history.back === "function") {
                /* counted until its popstate has reached every listener,
                   so page handlers (and a sheet opened meanwhile) skip it */
                pendingBacks += 1;
                backSettled = new Promise(resolve => {
                    let settled = false;
                    const settle = () => {
                        if (settled) return;
                        settled = true;
                        window.removeEventListener("popstate", onBack);
                        pendingBacks = Math.max(0, pendingBacks - 1);
                        resolve();
                    };
                    const onBack = event => {
                        sheetPops.add(event);
                        setTimeout(settle, 0);
                    };
                    window.addEventListener("popstate", onBack, { once: true });
                    /* a back that never fires popstate must not mute the page */
                    setTimeout(settle, 1000);
                });
                const tracked = backSettled;
                settling.add(tracked);
                tracked.then(() => settling.delete(tracked));
                history.back();
            }
        }
        historyPushed = false;

        const removed = new Promise(resolve => {

            let finished = false;
            let timer = null;

            const done = () => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                if (disposeHug) disposeHug();
                disposeHug = null;
                backdrop?.remove();
                panel = null;
                backdrop = null;
                restoreFocus = null;
                if (onClose) onClose();
                resolve();
            };

            if (prefersReducedMotion() || typeof panel.animate !== "function") {
                done();
                return;
            }

            const animation = panel.animate(
                [{ transform: "translateY(0)" }, { transform: "translateY(100%)" }],
                { duration: 160, easing: "ease-in" }
            );

            /* some engines (happy-dom among them) never deliver the animation
               events, so the timer below is the authority on completion */
            if (typeof animation.addEventListener === "function") {
                animation.addEventListener("finish", done, { once: true });
                animation.addEventListener("cancel", done, { once: true });
            }
            timer = setTimeout(done, 200);
        });

        const pending = Promise.all([removed, backSettled]).then(() => {
            if (closing === pending) closing = null;
        });
        closing = pending;

        return pending;
    }

    return {
        open,
        close,
        get isOpen() { return Boolean(panel); }
    };
}
