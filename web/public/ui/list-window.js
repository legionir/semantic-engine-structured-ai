"use strict";
/*
|--------------------------------------------------------------------------
| Windowed lists (Q7-5)
|--------------------------------------------------------------------------
|
| Events, Logs and Skills lists can hold hundreds of rows (the log ring
| keeps 2000 entries, the console event buffer up to 5000). Rendering them
| all keeps thousands of DOM nodes alive and makes every keystroke and
| every streamed event pay for the whole list. WindowedList renders only
| the rows around the viewport plus a small overscan, with spacer rows
| preserving the scroll height, so the list stays a list for assistive
| technology and for CSS while the DOM stays small.
|
| No hooks are used (the console has none): this is a class component with
| a rAF-throttled scroll listener. Row height is measured from the first
| rendered row and falls back to the `rowH` prop. When `disabled` is set
| (for example while a log row is expanded and rows no longer share one
| height) it renders every row, exactly like before.
|--------------------------------------------------------------------------
*/

import { Component } from "../vendor/preact.module.js";
import { html } from "../app/dom.js";


export const WINDOW_OVERSCAN = 6;
export const WINDOW_MIN_ITEMS = 40;
export const WINDOW_FALLBACK_ROW_H = 44;


/* the slice of rows to mount: pure, so the unit test covers the math */
export function windowRange(total, scrollTop, viewportH, rowH, overscan) {

    const count = Math.max(0, Math.floor(total || 0));
    const rh = Math.max(1, rowH || WINDOW_FALLBACK_ROW_H);
    const over =
        overscan === undefined
            ? WINDOW_OVERSCAN
            : Math.max(0, overscan);
    const top = Math.max(0, scrollTop || 0);
    const height = Math.max(0, viewportH || 0);

    if (count === 0) return { start: 0, end: 0 };

    const start =
        Math.max(0, Math.floor(top / rh) - over);
    const end =
        Math.min(count, Math.ceil((top + height) / rh) + over);

    return {
        start: Math.min(start, end),
        end
    };

}


export class WindowedList extends Component {

    constructor(props) {

        super(props);

        this.state = { top: 0, height: 0 };
        this.rowH = props.rowH || WINDOW_FALLBACK_ROW_H;
        this.measured = false;
        this.raf = 0;
        this.scroller = null;
        this.onScroll = this.onScroll.bind(this);
        this.setScroller = this.setScroller.bind(this);

    }


    setScroller(element) {

        this.scroller = element || null;

        if (element) {

            this.setState({
                top: element.scrollTop,
                height: element.clientHeight
            });

        }

    }


    onScroll(event) {

        const element = event.currentTarget;

        if (this.raf) return;

        this.raf = requestAnimationFrame(() => {

            this.raf = 0;

            this.setState({
                top: element.scrollTop,
                height: element.clientHeight
            });

        });

    }


    measure() {

        if (this.measured || !this.scroller) return;

        const first =
            this.scroller.querySelector("li:not(.wind-spacer)");

        if (!first) return;

        this.measured = true;

        const height = first.offsetHeight;

        if (height > 0 && Math.abs(height - this.rowH) > 1) {

            this.rowH = height;
            this.forceUpdate();

        }

    }


    componentDidMount() {

        this.measure();

        /* without layout (display:none ancestors, layout-free tests) the
           list cannot window: pinning and measuring wait for a real box */
        if (
            this.props.stickToBottom &&
            this.scroller &&
            this.scroller.scrollHeight > 0
        ) {

            this.scroller.scrollTop = this.scroller.scrollHeight;

        }

    }


    componentDidUpdate(previous) {

        this.measure();

        /* live tail: while pinned to the end, new rows keep it pinned */
        if (
            this.props.stickToBottom &&
            this.scroller &&
            previous.items !== this.props.items
        ) {

            const element = this.scroller;
            const gap =
                element.scrollHeight -
                (element.scrollTop + element.clientHeight);

            if (gap < this.rowH * 2) element.scrollTop = element.scrollHeight;

        }

    }


    render(props, state) {

        const items = Array.isArray(props.items) ? props.items : [];
        const renderRow = props.renderRow;

        if (
            typeof renderRow !== "function" ||
            props.disabled ||
            items.length <= (props.minItems || WINDOW_MIN_ITEMS)
        ) {

            return html`<ul
                class=${props.listClass || ""}
                onScroll=${props.onScroll}
            >${items.map(renderRow || (item => item))}</ul>`;

        }

        /* no measurable box yet (a hidden tree, a layout-free test page):
           render everything rather than a wrong window */
        const height = state.height || props.viewH || 0;

        if (!height) {

            return html`<ul
                class=${props.listClass || ""}
                onScroll=${props.onScroll}
                ref=${this.setScroller}
            >${items.map(renderRow)}</ul>`;

        }

        const range =
            windowRange(items.length, state.top, height, this.rowH, props.overscan);
        const topPad = range.start * this.rowH;
        const bottomPad = (items.length - range.end) * this.rowH;

        return html`<ul
            class=${props.listClass || ""}
            onScroll=${this.onScroll}
            ref=${this.setScroller}
            data-windowed="1"
        >
            ${topPad > 0
                ? html`<li
                    class="wind-spacer"
                    aria-hidden="true"
                    style=${`height:${topPad}px`}
                />`
                : null}
            ${items.slice(range.start, range.end).map(renderRow)}
            ${bottomPad > 0
                ? html`<li
                    class="wind-spacer"
                    aria-hidden="true"
                    style=${`height:${bottomPad}px`}
                />`
                : null}
        </ul>`;

    }

}
