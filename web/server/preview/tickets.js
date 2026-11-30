"use strict";

/*
|--------------------------------------------------------------------------
| Preview: sign-in for a preview host
|--------------------------------------------------------------------------
|
| A subdomain or a tunnel is another origin, so the console's cookie does
| not reach it. The console hands out a ticket instead: a short-lived,
| single-use, signed note naming what it opens ("sub:3000", "tun:<id>").
| The preview host trades it at /__preview/auth for its own HttpOnly
| cookie, signed the same way and bound to the same scope.
|
| The key is random per server start, so a restart signs everyone out of
| every preview; nothing is stored on disk.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");

const LIMITS = Object.freeze({
    ticketMs: 60_000,
    sessionMs: 12 * 60 * 60 * 1000,
    usedTickets: 1000
});

const COOKIE = "structured_ai_preview";


function createTickets({ now = () => Date.now() } = {}) {

    const key = crypto.randomBytes(32);
    const used = new Map();

    const sign = payload => crypto.createHmac("sha256", key).update(payload).digest("base64url");

    function seal(fields) {
        const payload = Buffer.from(JSON.stringify(fields)).toString("base64url");
        return `${payload}.${sign(payload)}`;
    }

    function open(token, kind) {

        if (typeof token !== "string" || token.length > 2048) return null;

        const [payload, signature] = token.split(".");

        if (!payload || !signature) return null;

        const expected = Buffer.from(sign(payload));
        const supplied = Buffer.from(signature);

        if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;

        let fields;

        try {
            fields = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        } catch {
            return null;
        }

        if (!fields || fields.k !== kind || typeof fields.s !== "string" || !(fields.e > now())) return null;

        return fields;
    }

    function forget() {
        const time = now();
        for (const [nonce, expires] of used) if (expires <= time) used.delete(nonce);
        while (used.size > LIMITS.usedTickets) used.delete(used.keys().next().value);
    }

    return {

        /* a ticket for one scope, valid for a minute */
        issue(scope) {
            return seal({ k: "t", s: scope, e: now() + LIMITS.ticketMs, n: crypto.randomBytes(9).toString("base64url") });
        },

        /* the scope a ticket opens, once; null when it is forged, expired or spent */
        redeem(ticket) {

            const fields = open(ticket, "t");

            if (!fields || used.has(fields.n)) return null;

            forget();
            used.set(fields.n, fields.e);

            return fields.s;
        },

        session(scope) {
            return seal({ k: "s", s: scope, e: now() + LIMITS.sessionMs });
        },

        /* whether a cookie value is a live session for this scope */
        verify(value, scope) {
            const fields = open(value, "s");
            return Boolean(fields && fields.s === scope);
        }
    };
}


module.exports = { COOKIE, LIMITS, createTickets };
