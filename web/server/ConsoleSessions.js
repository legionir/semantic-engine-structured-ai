"use strict";

const { newConsoleToken } = require("./Middleware");

/* Browser credentials are opaque. Only this process holds the authority
   associated with them; restart, expiry and logout all end the session. */
class ConsoleSessions {

    constructor({ ttlMs, max, now = Date.now }) {
        this.ttlMs = ttlMs;
        this.max = max;
        this.now = now;
        this.entries = new Map();
    }

    issue(authority) {
        const now = this.now();
        for (const session of this.entries.values()) {
            if (session.expiresAt <= now) this.revoke(session.id);
        }
        while (this.entries.size >= Math.max(1, this.max())) {
            this.revoke(this.entries.keys().next().value);
        }
        const session = {
            id: newConsoleToken(),
            authority,
            expiresAt: now + this.ttlMs(),
            connections: new Set()
        };
        this.entries.set(session.id, session);
        return session;
    }

    get(id) {
        const session = this.entries.get(id);
        if (!session) return null;
        if (session.expiresAt > this.now()) return session;
        this.revoke(id);
        return null;
    }

    track(id, close) {
        const session = this.get(id);
        if (!session) {
            close();
            return () => {};
        }
        session.connections.add(close);
        /* Node timers have a shorter maximum than the configured TTL. */
        if (!session.timer) this.scheduleExpiry(session);
        return () => {
            session.connections.delete(close);
            if (!session.connections.size) {
                clearTimeout(session.timer);
                session.timer = null;
            }
        };
    }

    scheduleExpiry(session) {
        const delay = Math.min(2_147_483_647, Math.max(1, session.expiresAt - this.now()));
        session.timer = setTimeout(() => {
            if (session.expiresAt <= this.now()) this.revoke(session.id);
            else this.scheduleExpiry(session);
        }, delay);
        session.timer.unref();
    }

    revoke(id) {
        const session = this.entries.get(id);
        if (!session) return false;
        this.entries.delete(id);
        clearTimeout(session.timer);
        for (const close of session.connections) close();
        session.connections.clear();
        return true;
    }

    close() {
        for (const id of this.entries.keys()) this.revoke(id);
    }
}

module.exports = ConsoleSessions;
