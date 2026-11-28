"use strict";

const { sendSseHeaders, writeSse } = require("./Response");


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

        try {
            res.destroy();
        } catch {
            /* already gone */
        }

        return true;
    }


    attach(req, res, client, snapshot) {

        sendSseHeaders(res);
        writeSse(res, snapshot);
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

        req.on("close", () => this.remove(client));
        return client;
    }


    remove(client) {

        const timer = this.timers.get(client);

        if (timer) {
            clearInterval(timer);
            this.timers.delete(client);
        }

        this.clients.delete(client);
    }


    broadcast(event, transform = value => value) {

        for (const client of [...this.clients]) {

            const visible = transform(event, client);

            if (!visible || this.dropIfBacklogged(client)) {
                continue;
            }

            try {
                writeSse(client.res, visible);
            } catch {
                this.remove(client);
            }
        }
    }


    close() {

        for (const client of [...this.clients]) {
            this.remove(client);
            try {
                client.res.end();
            } catch {
                /* already closed */
            }
        }
    }


    size() {
        return this.clients.size;
    }
}


module.exports = {
    SseHub
};
