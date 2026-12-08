"use strict";

/*
|---------------------------------------------------------------------------
| Reconnect backoff (UI-5.3, B4)
|---------------------------------------------------------------------------
|
| The event stream's client-side retry schedule: base * 2^attempt capped at
| `cap`, plus a bounded jitter so a server blip does not re-sync every
| client onto the same retry instant. Pure and injectable for tests.
|---------------------------------------------------------------------------
*/

export const DEFAULTS = Object.freeze({ base: 1000, cap: 15000, jitter: 250 });

export function nextDelay(attempt, { base = DEFAULTS.base, cap = DEFAULTS.cap, jitter = DEFAULTS.jitter, random = Math.random } = {}) {

    const step = Number(attempt) || 0;
    const exponential = Math.min(cap, base * 2 ** step);

    return Math.round(exponential + (jitter > 0 ? random() * jitter : 0));
}


/*
| S2-4 / B4: a server that refuses with 429 says when to come back in
| Retry-After, as seconds or as an HTTP date. Returns milliseconds (0 when
| absent or unreadable), never more than `max`, so a wrong clock or a huge
| value cannot park the page for good.
*/
export function retryAfterMs(value, { now = Date.now(), max = 300000 } = {}) {

    const text = String(value ?? "").trim();

    if (!text) return 0;

    const ms = /^\d+(\.\d+)?$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;

    return Number.isFinite(ms) ? Math.min(max, Math.max(0, Math.round(ms))) : 0;
}


/* the wait before the next attempt: the backoff, or longer when the server asked */
export function reconnectDelay(attempt, retryAfter = 0, options = {}) {

    return Math.max(nextDelay(attempt, options), Number(retryAfter) || 0);
}
