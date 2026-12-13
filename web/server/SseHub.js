"use strict";

const core = require("../../agent");
const { sendSseHeaders, writeSse } = require("./Response");
const { TRANSIENT_EVENT_TYPES } = core.EventTypes;
const { lastStreamId, streamId } = require("./console/event-retention");
const BestEffort = core.BestEffort;


/*
|--------------------------------------------------------------------------
| SSE hub — EXECUTION_PLAN Phase 23
|--------------------------------------------------------------------------
|
| Keeps client lifecycle and keep-alives out of route/controller code. The
| event transformer is per client so project authorization/filtering remains
| enforced for every live event and not only for the initial snapshot.
|
| A client that stops reading (a phone put to sleep with the socket still
| open, a stalled proxy) must not make the server hold every later event
| for it: once more than `maxBufferedBytes` wait unsent on its socket it
| is dropped. EventSource reconnects by itself and the reconnect starts
| with a fresh snapshot, so the client loses nothing it cannot redraw.
|--------------------------------------------------------------------------
*/

class SseHub {

    constructor({ clients, keepAliveMs = 15_000, maxBufferedBytes = 4 * 1024 * 1024 } = {}) {
        this.clients = clients || new Set();
        this.keepAliveMs = keepAliveMs;
        this.maxBufferedBytes = maxBufferedBytes;
        this.timers = new Map();
    }


    /* true when the client is too far behind and was dropped */
    dropIfBacklogged(client) {

        const res = client.res;

        if (!res || !(Number(res.writableLength) > this.maxBufferedBytes)) {
            return false;
        }

        this.remove(client);

        /* already gone */
        BestEffort.destroy(res);

        return true;
    }


    attach(req, res, client, snapshot) {

        sendSseHeaders(res);
        const snap = snapshot && snapshot.snapshot;
        if (snap && snap.config_tag) client.configTag = snap.config_tag;
        writeSse(res, snapshot, snap ? lastStreamId(snap) : undefined);
        this.clients.add(client);

        const timer = setInterval(
            () => {
                if (this.dropIfBacklogged(client)) return;
                try {
                    res.write(": ping\n\n");
                } catch {
                    this.remove(client);
                }
            },
            this.keepAliveMs
        );

        this.timers.set(client, timer);

        client.untrackConsoleStream = req.trackConsoleStream?.(() => {
            this.remove(client);
            BestEffort.destroy(res);
        });
        res.once?.("close", () => this.remove(client));
        return client;
    }


    remove(client) {

        const timer = this.timers.get(client);

        if (timer) {
            clearInterval(timer);
            this.timers.delete(client);
        }

        client.untrackConsoleStream?.();
        this.clients.delete(client);
    }


    broadcast(event, transform = value => value) {

        for (const client of [...this.clients]) {

            const visible = transform(event, client);

            if (!visible || this.dropIfBacklogged(client)) {
                continue;
            }

            try {
                /* a stored event is a resume point; a live-only one is not (plan U5) */
                const resumable = typeof visible.seq === "number" && !TRANSIENT_EVENT_TYPES.has(visible.type);
                writeSse(client.res, visible, resumable ? streamId(visible.seq, client.configTag) : undefined);
            } catch {
                this.remove(client);
            }
        }
    }


    close() {

        for (const client of [...this.clients]) {
            this.remove(client);
            /* already closed */
            BestEffort.end(client.res);
        }
    }


    size() {
        return this.clients.size;
    }
}


module.exports = {
    SseHub
};
