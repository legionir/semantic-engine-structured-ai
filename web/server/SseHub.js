"use strict";

const core = require("../../agent");
const { sendError, sendSseHeaders, writeSseData } = require("./Response");
const { TRANSIENT_EVENT_TYPES } = core.EventTypes;
const { lastStreamId, streamId } = require("./console/event-retention");
const BestEffort = core.BestEffort;

/* Separate per-connection and per-principal caps stop one browser or
   credential from taking all slots. A hub-wide queue cap bounds bursts. */
class SseHub {
    constructor({ clients, keepAliveMs = 15_000, maxBufferedBytes = 4 * 1024 * 1024,
        maxTotalBufferedBytes = 32 * 1024 * 1024, maxClients = 256, maxPerPrincipal = 24 } = {}) {
        this.clients = clients || new Set();
        this.keepAliveMs = keepAliveMs;
        this.maxBufferedBytes = maxBufferedBytes;
        this.maxTotalBufferedBytes = maxTotalBufferedBytes;
        this.maxClients = maxClients;
        this.maxPerPrincipal = maxPerPrincipal;
        this.principals = new Map();
        this.timer = null;
    }

    drop(client) {
        this.remove(client);
        BestEffort.destroy(client.res);
    }

    buffered(client) {
        return Number(client.res?.writableLength) || 0;
    }

    bufferedTotal() {
        let bytes = 0;
        for (const client of this.clients) bytes += this.buffered(client);
        return bytes;
    }

    /* Reserve global headroom based on actual pending socket bytes, not
       the submitted data size: fast sockets normally leave no backlog. */
    fanOut(write) {
        let total = this.bufferedTotal();
        for (const client of [...this.clients]) {
            if (!this.clients.has(client)) continue;
            const before = this.buffered(client);
            try {
                if (before <= this.maxBufferedBytes && (total <= this.maxTotalBufferedBytes || before === 0)) {
                    write(client);
                    const after = this.buffered(client);
                    if (after <= this.maxBufferedBytes && (after === 0 || total - before + after <= this.maxTotalBufferedBytes)) {
                        total += after - before;
                        continue;
                    }
                }
            } catch {
                /* A socket closed during the write; reconnect can replay. */
                total -= before;
                this.drop(client);
                continue;
            }
            total -= before;
            this.drop(client);
        }
    }

    attach(req, res, client, snapshot) {
        const principal = req.consoleStreamPrincipal?.();
        if (this.clients.size >= this.maxClients ||
            (principal && (this.principals.get(principal) || 0) >= this.maxPerPrincipal) ||
            this.bufferedTotal() >= this.maxTotalBufferedBytes) {
            sendError(res, 429, "too many event streams; close an unused stream and reconnect");
            return null;
        }

        sendSseHeaders(res);
        const snap = snapshot && snapshot.snapshot;
        if (snap?.config_tag) client.configTag = snap.config_tag;
        writeSseData(res, JSON.stringify(snapshot), snap ? lastStreamId(snap) : undefined);
        this.clients.add(client);
        client.ssePrincipal = principal;
        if (principal) this.principals.set(principal, (this.principals.get(principal) || 0) + 1);
        res.once?.("close", () => this.remove(client));
        client.untrackConsoleStream = req.trackConsoleStream?.(() => this.drop(client));
        if (!this.clients.has(client)) {
            client.untrackConsoleStream?.();
            return null;
        }
        if (this.buffered(client) > this.maxBufferedBytes || this.bufferedTotal() > this.maxTotalBufferedBytes) {
            this.drop(client);
            return null;
        }
        if (!this.timer) {
            this.timer = setInterval(() => this.fanOut(c => c.res.write(": ping\n\n")), this.keepAliveMs);
            this.timer.unref?.();
        }
        return client;
    }

    remove(client) {
        if (!this.clients.delete(client)) return;
        const principal = client.ssePrincipal;
        if (principal) {
            const remaining = this.principals.get(principal) - 1;
            if (remaining > 0) this.principals.set(principal, remaining);
            else this.principals.delete(principal);
        }
        client.untrackConsoleStream?.();
        if (!this.clients.size && this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    broadcast(event, transform = value => value) {
        /* Memoize by identity only, in this one broadcast and only after
           this client's transform. Different projections serialize alone. */
        const data = new Map();
        this.fanOut(client => {
            const visible = transform(event, client);
            if (!visible) return;
            if (!data.has(visible)) data.set(visible, JSON.stringify(visible));
            const resumable = typeof visible.seq === "number" && !TRANSIENT_EVENT_TYPES.has(visible.type);
            writeSseData(client.res, data.get(visible), resumable ? streamId(visible.seq, client.configTag) : undefined);
        });
    }

    close() {
        for (const client of [...this.clients]) {
            this.remove(client);
            BestEffort.end(client.res);
        }
    }

    size() {
        return this.clients.size;
    }
}

module.exports = { SseHub };
