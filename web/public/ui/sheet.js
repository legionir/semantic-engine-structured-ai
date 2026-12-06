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
|
|--------------------------------------------------------------------------
*/

const FOCUSABLE = [
    "a[href]", "button:not([disabled])", "input:not([disabled])",
    "select:not([disabled])", "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])"
].join(",");

export function createSheet({ title, content, trigger, onClose, label, className } = {}) {

    let panel = null;
    let backdrop = null;
    let restoreFocus = null;
    let dragStartY = null;
    let dragDelta = 0;
    let historyPushed = false;
    let closing = false;

    function onKey(event) {

        if (event.key === "Escape") {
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

    function onPopState() {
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

        closing = false;
        restoreFocus = trigger || document.activeElement;

        build();
        document.body.append(backdrop);

        if (typeof history.pushState === "function") {
            history.pushState({ sSheet: true }, "");
            historyPushed = true;
        }

        window.addEventListener("popstate", onPopState);
        document.addEventListener("keydown", onKey, true);

        const focusable = panel.querySelector(FOCUSABLE);
        (focusable || panel).focus();
    }

    function close({ fromBack = false } = {}) {

        if (!panel || closing) return;

        closing = true;

        window.removeEventListener("popstate", onPopState);
        document.removeEventListener("keydown", onKey, true);

        if (historyPushed && !fromBack && typeof history.back === "function") {
            history.back();
        }
        historyPushed = false;

        const done = () => {
            backdrop?.remove();
            panel = null;
            backdrop = null;
            if (restoreFocus && typeof restoreFocus.focus === "function") {
                restoreFocus.focus();
            }
            restoreFocus = null;
            closing = false;
            if (onClose) onClose();
        };

        if (typeof panel.animate !== "function") {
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
        setTimeout(done, 200);
    }

    return {
        open,
        close,
        get isOpen() { return Boolean(panel); }
    };
}
