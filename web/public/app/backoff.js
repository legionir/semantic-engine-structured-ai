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
