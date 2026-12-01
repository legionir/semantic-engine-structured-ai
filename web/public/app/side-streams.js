/*
|--------------------------------------------------------------------------
| Side streams (plan U4)
|--------------------------------------------------------------------------
|
| Besides the console's own event stream, a dialog may follow one more:
| the logs, a terminal, a process's output. Browsers allow six HTTP/1.1
| connections per host, shared by every tab, so a page holds at most two
| streams: its event stream and the side stream of the newest dialog that
| has one. A dialog under another one lets go of its stream and takes it
| up again when it is on top; a hidden tab lets go of it after a minute.
|
| A side stream looks like an EventSource (onmessage, onerror, readyState,
| close). Taking a stream up again is a reconnect: the server's snapshot
| redraws the dialog, as after any dropped connection.
|--------------------------------------------------------------------------
*/

import { createEventSource } from "./auth-transport.js";

const open = [];

/* how long a hidden tab keeps its streams (tests shorten it) */
export const sideStreamOptions = { hiddenGraceMs: 60000 };
let hidden = false;
let hiddenTimer = null;


class SideStream {

    constructor(url) {
        this.url = url;
        this.source = null;
        this.closed = false;
        this.onmessage = null;
        this.onerror = null;
    }

    get readyState() {
        if (this.closed) return 2;
        return this.source ? this.source.readyState : 0;
    }

    attach() {
        if (this.source || this.closed) return;
        const source = createEventSource(this.url);
        source.onmessage = message => this.onmessage?.(message);
        source.onerror = error => this.onerror?.(error);
        this.source = source;
    }

    detach() {
        const source = this.source;
        this.source = null;
        if (!source) return;
        source.onmessage = null;
        source.onerror = null;
        try {
            source.close();
        } catch {
            /* already closed */
        }
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.detach();
        const index = open.indexOf(this);
        if (index !== -1) open.splice(index, 1);
        settle();
    }
}


/* only the newest open side stream is connected, and none in a hidden tab */
function settle() {

    open.forEach((stream, index) => {
        if (!hidden && index === open.length - 1) stream.attach();
        else stream.detach();
    });
}


export function openSideStream(url) {

    const stream = new SideStream(url);
    open.push(stream);
    settle();
    return stream;
}


/* how many side streams are connected now (tests) */
export function connectedSideStreams() {

    return open.filter(stream => stream.source).length;
}


if (typeof document !== "undefined" && typeof document.addEventListener === "function") {

    document.addEventListener("visibilitychange", () => {

        clearTimeout(hiddenTimer);

        if (document.hidden) {
            hiddenTimer = setTimeout(() => {
                hidden = true;
                settle();
            }, sideStreamOptions.hiddenGraceMs);
        } else if (hidden) {
            hidden = false;
            settle();
        }
    });
}
