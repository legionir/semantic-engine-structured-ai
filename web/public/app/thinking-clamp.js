/*
|--------------------------------------------------------------------------
| Thinking: clamped to a few lines, with More / Less (C3-1, U9)
|--------------------------------------------------------------------------
|
| A reasoning block used to be a 320px scroller inside the chat scroller.
| Now it shows at most its first 8 lines (CSS: .thinking-clamp.clamped,
| --thinking-lines; no inline style under the console's CSP; `lines`
| only feeds the estimate below; a short one simply fits) and, when it holds more, a More
| button; Less folds it again. Whether there is more to show is
| measured in a browser (the box's scrollHeight against its height) and
| estimated from the text where there is no layout.
|
| Toggling never makes the conversation jump: the button stays where the
| reader's eye is. Its position before and after the toggle is compared
| and the chat scroller (#chat, or the nearest scrolling ancestor) moves
| by the difference, so a Less from deep inside a long block lands the
| reader on the button, not somewhere further down the chat.
|--------------------------------------------------------------------------
*/

import { Component } from "../vendor/preact.module.js";
import { html } from "./dom.js";


/* the text alone says it is longer than `lines` lines (no layout to ask) */
export function looksLong(text, lines) {

    const value = String(text || "");

    return value.split("\n").length > lines || value.length > lines * 90;
}


/* the element the chat scrolls in: #chat in the console, else the nearest scroller */
function scrollerOf(node) {

    const chat = node?.closest?.("#chat");

    if (chat) return chat;

    for (let parent = node?.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight > parent.clientHeight + 1) return parent;
    }

    return null;
}


export class ThinkingClamp extends Component {

    constructor(props) {
        super(props);
        this.state = { expanded: false, measured: null };
        this.box = null;
        this.button = null;
        this.anchor = null;
    }


    /* a browser with layout says whether the clamped box hides anything */
    measure() {

        const box = this.box;

        if (!box || this.state.expanded || !(box.clientHeight > 0)) return;

        const measured = box.scrollHeight > box.clientHeight + 1;

        if (measured !== this.state.measured) this.setState({ measured });
    }


    componentDidMount() {
        this.measure();
    }


    componentDidUpdate() {

        const anchor = this.anchor;
        this.anchor = null;

        if (anchor && anchor.scroller) {
            const top = this.button ? this.button.getBoundingClientRect().top : anchor.top;
            anchor.scroller.scrollTop = anchor.scrollTop + (top - anchor.top);
        }

        this.measure();
    }


    toggle = () => {

        const button = this.button;
        const scroller = scrollerOf(button);

        this.anchor = {
            scroller,
            scrollTop: scroller ? scroller.scrollTop : 0,
            top: button ? button.getBoundingClientRect().top : 0
        };

        this.setState({ expanded: !this.state.expanded });
    };


    render({ text, lines = 8, children }, { expanded, measured }) {

        const long = measured === null ? looksLong(text, lines) : measured;
        const more = long || expanded;

        return html`
            <div ref=${node => { this.box = node; }}
                class=${`thinking-clamp${expanded ? "" : " clamped"}`}
                data-lines=${lines}>
                ${children}
            </div>
            ${more ? html`<button type="button" class="thinking-more"
                ref=${node => { this.button = node; }}
                aria-expanded=${expanded ? "true" : "false"}
                onClick=${this.toggle}>${expanded ? "Less" : "More"}</button>` : null}`;
    }
}
