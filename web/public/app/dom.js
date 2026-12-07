/*
|--------------------------------------------------------------------------
| Rendering infrastructure
|--------------------------------------------------------------------------
|
| The console has no build step, so components are written with htm tagged
| templates over Preact's h(). Text interpolated into a template is always
| a text node: nothing here parses markup, and no view may assign
| innerHTML (test/ui/reactive.test.js enforces that).
|
| State lives in plain objects owned by store.js. A view does not subscribe
| to individual fields; it names the store regions it draws from, and
| mount() re-renders it — synchronously, inside the signal effect — when
| any of those regions is touched. Preact's diff then keeps every DOM node
| that did not change, which is what preserves focus, selection, scroll
| position and the open/closed state of <details> across updates.
|--------------------------------------------------------------------------
*/

import { Component, h, render, Fragment } from "../vendor/preact.module.js";
import htm from "../vendor/htm.module.js";
import { effect, untracked } from "../vendor/signals-core.module.js";
import { watch } from "./store.js";

export { h, render, Fragment, effect, untracked };

export const html = htm.bind(h);

export const byId = id => document.getElementById(id);


/*
| A component that is drawn again only when `same(previous, next)` says its
| props changed (plan U3): a long conversation does not redraw every bubble
| for one tool event. Handlers are not compared; they must read the store,
| not a value captured at render time.
*/
export function memo(component, same) {

    return class Memo extends Component {

        shouldComponentUpdate(next) {
            return !same(this.props, next);
        }

        render(props) {
            return component(props);
        }
    };
}


/*
| A view that throws must not take the event stream down with it: the
| error is reported, the panel says it could not be drawn, and every other
| region keeps rendering.
*/

function guarded(fn, fallback = null) {

    try {
        fn();
    } catch (error) {
        if (typeof console !== "undefined") console.error("[console] render failed:", error);
        if (fallback) {
            try {
                fallback(error);
            } catch {
                /* the error above is already reported */
            }
        }
    }
}


/*
| What a panel shows instead of itself when its view throws. The next
| successful render (the next change to its regions) replaces it.
*/
function renderFailure(container) {

    render(
        h("p", { class: "view-error", role: "alert" }, "This panel could not be drawn. The details are in the browser console."),
        container
    );
}


/*
| Renders `View(props)` into `container` now and again whenever one of the
| named regions changes. Returns a disposer that stops the updates and
| unmounts the tree. A missing container is not an error: the console
| must keep handling events even if a page variant leaves a panel out.
*/

export function mount(container, View, regions = [], props = {}, hooks = {}) {

    if (!container) {
        return () => {};
    }

    const stop = effect(() => {

        for (const name of regions) {
            watch(name);
        }

        untracked(() => guarded(() => {
            const memo = hooks.before ? hooks.before(container) : undefined;
            render(h(View, props), container);
            if (hooks.after) hooks.after(container, memo);
        }, () => renderFailure(container)));
    });

    return () => {
        stop();
        render(null, container);
    };
}


/*
| Keeps a static element of index.html (a status dot, a counter, a button
| label) in step with the store: `apply` runs now and whenever one of the
| regions changes. For elements whose children the store decides, use
| mount() instead.
*/

export function bind(regions, apply) {

    return effect(() => {

        for (const name of regions) {
            watch(name);
        }

        untracked(() => guarded(apply));
    });
}


/*
| A list that follows its newest entry only while the reader is already
| at the bottom: someone scrolled up to read is not yanked back down.
*/

const scrollStates = new WeakMap();

function scrollState(container) {

    let state = scrollStates.get(container);

    if (state) return state;

    const top = Number(container.scrollTop) || 0;
    const height = Number(container.scrollHeight) || 0;
    const client = Number(container.clientHeight) || 0;

    state = {
        atBottom: height - top - client <= 48,
        top,
        height,
        client
    };

    container.addEventListener("scroll", () => {
        const height = container.scrollHeight;
        const client = container.clientHeight;
        const top = container.scrollTop;
        const dimensionsChanged = height !== state.height || client !== state.client;

        if (!dimensionsChanged || top > state.top + 48) {
            state.atBottom = height - top - client <= 48;
        }

        state.top = top;
        state.height = height;
        state.client = client;
    }, { passive: true });

    if (typeof ResizeObserver === "function") {
        state.resizeObserver = new ResizeObserver(() => {
            if (!state.atBottom) return;
            container.scrollTop = container.scrollHeight;
            state.top = container.scrollTop;
            state.height = container.scrollHeight;
            state.client = container.clientHeight;
        });
        state.resizeObserver.observe(container);
    }

    scrollStates.set(container, state);

    return state;
}


export const stickToBottom = {

    before(container) {
        const state = scrollState(container);
        const top = Number(container.scrollTop) || 0;
        const height = Number(container.scrollHeight) || 0;
        const client = Number(container.clientHeight) || 0;
        const dimensionsChanged = height !== state.height || client !== state.client;

        if (!dimensionsChanged || top > state.top + 48) {
            state.atBottom = height - top - client <= 48;
        }

        state.top = top;
        state.height = height;
        state.client = client;

        return state.atBottom;
    },

    after(container, atBottom) {
        const state = scrollState(container);
        state.atBottom = atBottom;

        if (!atBottom) return;

        const moveToBottom = () => {
            if (!state.atBottom) return;
            container.scrollTop = container.scrollHeight;
            state.top = container.scrollTop;
            state.height = container.scrollHeight;
            state.client = container.clientHeight;
        };

        moveToBottom();

        const reapplyAfterLayout = remaining => {
            globalThis.requestAnimationFrame?.(() => {
                if (!state.atBottom) return;
                moveToBottom();
                if (remaining > 1) reapplyAfterLayout(remaining - 1);
            });
        };
        reapplyAfterLayout(3);
    }
};


/* stickToBottom for a scroller inside the mounted view */
export function stickInside(selector) {

    return {
        before: container => {
            const target = container.querySelector(selector);
            return target ? stickToBottom.before(target) : true;
        },
        after: (container, atBottom) => {
            const target = container.querySelector(selector);
            if (target) stickToBottom.after(target, atBottom);
        }
    };
}


/*
| A modal body is a detached element the Modal service places in the
| dialog; `className` makes it the view's root (".detail", ".settings"…)
| so the dialog keeps the structure it always had. The caller disposes
| the returned function from the modal's onClose, so a closed modal never
| keeps re-rendering in the background.
*/

export function mountInModal(handle, View, regions = [], props = {}, className = "", hooks = {}) {

    const container = document.createElement("div");

    if (className) container.className = className;

    const dispose = mount(container, View, regions, { ...props, handle }, hooks);

    handle.setBody(container);

    return dispose;
}


/*
| Classic DOM helper for the few places that still hand a finished node to
| the Modal service (footers). Text goes through textContent only.
*/

export function create(tag, className, text) {

    const element = document.createElement(tag);

    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = text;

    return element;
}


export function clear(element) {

    if (element) element.replaceChildren();

    return element;
}
