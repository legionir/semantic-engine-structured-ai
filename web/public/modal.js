"use strict";

/*
| Modal service
| -------------
|
| Three different things in this console need to interrupt the operator:
| settings, an approval request, and the detail of one executed call.
| Written three times they would drift apart, so they share one service.
|
|   Modal.open({ title, subtitle, body, footer })  ->  handle
|
| A modal is a backdrop plus a dialog. The header and the footer are
| optional, because a detail view wants a header and no buttons while an
| approval wants both. Escape and a click on the backdrop close the
| topmost dismissible modal, focus returns to whatever had it before,
| and the page behind stops scrolling while at least one modal is open.
*/

const Modal = (() => {

    const stack = [];
    let modalTitleSeq = 0;
    const madeInert = new Set();
    let childObserver = null;

    function topLayer() {
        const layers = document.querySelectorAll("body > .modal-backdrop, body > .s-sheet-backdrop:not([data-sheet-exiting])");
        return layers[layers.length - 1];
    }

    function syncBackground() {
        const foreground = stack.length ? topLayer() : null;
        if (foreground && !childObserver && typeof MutationObserver === "function") {
            childObserver = new MutationObserver(syncBackground);
            childObserver.observe(document.body, { childList: true });
        } else if (!foreground && childObserver) {
            childObserver.disconnect();
            childObserver = null;
        }
        for (const node of madeInert) {
            if (!foreground || node === foreground || !node.isConnected) {
                if (!node.hasAttribute("data-sheet-exiting")) node.removeAttribute("inert");
                madeInert.delete(node);
            }
        }
        if (!foreground) return;
        for (const node of document.body.children) {
            if (node !== foreground && !node.hasAttribute("inert")) {
                node.setAttribute("inert", "");
                madeInert.add(node);
            }
        }
    }

    function focusable(dialog) {
        return [...dialog.querySelectorAll("a[href], area[href], button, input, select, textarea, iframe, summary, [contenteditable='true'], [tabindex]")]
            .filter(node => node.tabIndex >= 0 && !node.matches(":disabled, input[type='hidden']") &&
                !node.closest("[hidden], [inert]") &&
                (!node.ownerDocument.defaultView?.getComputedStyle ||
                    node.ownerDocument.defaultView.getComputedStyle(node).visibility !== "hidden") &&
                (node.offsetParent !== null || node.getClientRects().length > 0 ||
                    node === dialog.ownerDocument.activeElement))
            .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
    }

    function focusFirst(handle) {
        (focusable(handle.element)[0] || handle.element).focus();
    }


    function escape(value) {

        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }


    function asNode(content) {

        if (content === null || content === undefined) {
            return null;
        }

        if (typeof content === "string") {

            const holder =
                document.createElement("div");

            /* strings are text, never markup: a message or a template the
               model or the operator wrote cannot inject into the dialog */
            holder.innerHTML = escape(content);

            return holder;
        }

        return content;
    }


    /*
    | A caller may pass a getter instead of a value when the text is only
    | known at open time. Without this the function itself would be
    | stringified into the header.
    */

    function asText(value) {

        const resolved =
            typeof value === "function" ? value() : value;

        return resolved ?? "";
    }


    function fill(slot, content) {

        slot.innerHTML = "";

        const node = asNode(content);

        if (node) {
            slot.appendChild(node);
        }

        slot.hidden = node === null;
    }


    function top() {

        return stack[stack.length - 1] || null;
    }


    function open(options = {}) {

        const {
            title = null,
            subtitle = null,
            body = null,
            footer = null,
            size = "medium",
            dismissible = true,
            className = "",
            onClose = null,
            /* plan U2: asked before the operator closes it (✕, backdrop,
               Escape, a tab switch); false or a promise of false keeps it
               open. close() from code is not asked. */
            beforeClose = null
        } = options;

        const backdrop =
            document.createElement("div");

        backdrop.className = "modal-backdrop";

        const dialog =
            document.createElement("div");

        dialog.className =
            `modal modal-${size}${className ? ` ${className}` : ""}`;

        dialog.tabIndex = -1;
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");

        const header =
            document.createElement("div");

        header.className = "modal-head";

        const heading =
            document.createElement("div");

        heading.className = "modal-title";

        const titleText =
            document.createElement("h2");

        const subtitleText =
            document.createElement("span");

        subtitleText.className = "modal-subtitle";

        /* Q7-4: every dialog names itself from its visible title. */
        modalTitleSeq += 1;
        titleText.id = `modal-title-${modalTitleSeq}`;
        dialog.setAttribute("aria-labelledby", titleText.id);

        heading.append(titleText, subtitleText);

        const closeButton =
            document.createElement("button");

        closeButton.type = "button";
        closeButton.className = "modal-close";
        closeButton.setAttribute("aria-label", "close");
        closeButton.textContent = "✕";

        header.append(heading, closeButton);

        const content =
            document.createElement("div");

        content.className = "modal-body";

        const foot =
            document.createElement("div");

        foot.className = "modal-foot";

        dialog.append(header, content, foot);

        backdrop.appendChild(dialog);

        let previouslyFocused = document.activeElement;

        /* A callback is application code. It must never be able to leave a
           modal in the internal stack or the page permanently scroll-locked
           when it throws during cleanup. */
        let closeCallbackRan = false;
        let asking = false;

        const handle = {
            element: dialog,

            backdrop,

            replaceRestoreTarget: (removed, fallback) => {
                if (removed.contains(previouslyFocused)) previouslyFocused = fallback;
            },

            dismissible,

            isOpen: () => stack.includes(handle),

            setTitle(value) {

                const text = asText(value);

                titleText.textContent = text;

                header.hidden =
                    text === "" &&
                    subtitleText.textContent === "" &&
                    !dismissible;

                return handle;
            },

            setSubtitle(value) {

                const text = asText(value);

                subtitleText.textContent = text;
                subtitleText.hidden = text === "";

                return handle;
            },

            setBody(value) {

                fill(content, value);

                return handle;
            },

            setFooter(value) {

                fill(foot, value);

                return handle;
            },

            /* an operator's close: true when closed now, false when kept
               open or waiting for the answer of beforeClose */
            requestClose(reason) {

                if (!stack.includes(handle) || asking) return false;
                if (typeof beforeClose !== "function") {
                    handle.close(reason);
                    return true;
                }

                let answer;
                try {
                    answer = beforeClose(reason);
                } catch {
                    answer = true;
                }

                if (answer && typeof answer.then === "function") {
                    asking = true;
                    answer.then(
                        ok => { asking = false; if (ok !== false) handle.close(reason); },
                        () => { asking = false; }
                    );
                    return false;
                }

                if (answer === false) return false;

                handle.close(reason);
                return true;
            },

            close(reason) {

                const index = stack.indexOf(handle);

                if (index === -1) {
                    return;
                }

                /* Remove the handle first. Even if a callback fails, a later
                   click must be able to open another modal. */
                const ownedFocus = topLayer() === backdrop;
                stack.splice(index, 1);
                for (const openModal of stack) openModal.replaceRestoreTarget(backdrop, previouslyFocused);

                try {
                    backdrop.remove();
                } finally {
                    if (stack.length === 0) {
                        document.body.classList.remove("modal-open");
                    }

                    syncBackground();
                    if (ownedFocus) {
                        const next = top();
                        if (previouslyFocused?.isConnected && !previouslyFocused.closest("[inert], [hidden]") &&
                            (!next || next.element.contains(previouslyFocused))) previouslyFocused.focus();
                        if (next && !next.element.contains(document.activeElement)) focusFirst(next);
                    }
                }

                if (!closeCallbackRan && typeof onClose === "function") {
                    closeCallbackRan = true;

                    try {
                        onClose(reason);
                    } catch {
                        /* Closing a modal is best-effort cleanup. A component
                           callback must not strand the rest of the console. */
                    }
                }
            }
        };

        closeButton.hidden = !dismissible;

        closeButton.addEventListener(
            "click",
            () => handle.requestClose("close-button")
        );

        backdrop.addEventListener("mousedown", event => {

            /*
            | Only a press that starts on the backdrop itself closes, so
            | a text selection dragged out of the dialog does not.
            */

            if (event.target === backdrop && dismissible) {
                handle.requestClose("backdrop");
            }
        });

        handle.setTitle(title);
        handle.setSubtitle(subtitle);
        handle.setBody(body);
        handle.setFooter(footer);

        header.hidden =
            asText(title) === "" &&
            asText(subtitle) === "" &&
            !dismissible;

        document.body.appendChild(backdrop);
        document.body.classList.add("modal-open");

        stack.push(handle);

        syncBackground();
        focusFirst(handle);

        return handle;
    }


    function button(label, className, onClick) {

        const element =
            document.createElement("button");

        element.type = "button";
        element.className = className || "";
        element.textContent = label;

        if (onClick) {
            element.addEventListener("click", onClick);
        }

        return element;
    }


    function row(...children) {

        const element =
            document.createElement("div");

        element.className = "modal-row";

        element.append(...children.filter(Boolean));

        return element;
    }


    /*
    | A modal that is not dismissible blocks Escape as well as the
    | backdrop: it is waiting for a decision, and cancelling it by
    | accident is exactly what it exists to prevent.
    */

    function closeTop(reason) {

        const handle = top();

        if (!handle || !handle.dismissible) {
            return false;
        }

        return handle.requestClose(reason);
    }


    if (typeof document !== "undefined") {

        document.addEventListener("keydown", event => {

            const handle = top();
            if (!handle || topLayer() !== handle.backdrop || event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                closeTop("escape");
                return;
            }
            if (event.key !== "Tab") return;
            const nodes = focusable(handle.element);
            const active = document.activeElement;
            const index = nodes.indexOf(active);
            if (index < 0 || (event.shiftKey ? index === 0 : index === nodes.length - 1)) {
                event.preventDefault();
                ((event.shiftKey ? nodes[nodes.length - 1] : nodes[0]) || handle.element).focus();
            }

        });
    }


    return {
        open,
        button,
        row,
        escape,
        closeTop,
        get openCount() {
            return stack.length;
        }
    };
})();


if (typeof module !== "undefined" && module.exports) {
    module.exports = Modal;
}