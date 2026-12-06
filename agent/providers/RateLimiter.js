"use strict";

/*
|--------------------------------------------------------------------------
| Client-side provider rate limiter (RT-21)
|--------------------------------------------------------------------------
|
| A provider that answers 429 at N requests/minute never sees more than N
| requests a minute from this client. Each endpoint gets its own sliding
| window of request starts, requests are spaced evenly across the window
| so bursts do not front-run the limit, and a 429 with Retry-After blocks
| that endpoint for the requested interval on top of the window.
|
| Enabled per role through ENDPOINT_<ROLE>_RPM, with PROVIDER_RPM as the
| fallback for every role; 0 disables the limiter.
|--------------------------------------------------------------------------
*/


function createRateLimiter({
    now = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {

    const windows = new Map();


    function stateOf(key) {

        if (!windows.has(key)) {
            windows.set(key, { starts: [], notBefore: 0 });
        }

        return windows.get(key);
    }


    /*
    | Resolves when the endpoint has a free slot under its rpm and records
    | the request start. rpm <= 0 (or not a number) disables the gate.
    */
    async function acquire(key, rpm) {

        if (!Number.isFinite(rpm) || rpm <= 0) {
            return;
        }

        const limit = Math.floor(rpm);
        const state = stateOf(key);

        for (;;) {

            const at = now();

            state.starts =
                state.starts.filter(start => at - start < 60000);

            let waitMs = 0;

            /* even spacing: never tighter than 60000 / rpm between starts */
            const newest =
                state.starts.length > 0
                    ? state.starts[state.starts.length - 1]
                    : null;

            if (newest !== null) {
                waitMs = Math.max(waitMs, newest + 60000 / limit - at);
            }

            /* sliding window: at most `limit` starts in the last minute */
            if (state.starts.length >= limit) {
                waitMs = Math.max(waitMs, state.starts[0] + 60000 - at);
            }

            /* a 429's Retry-After blocks the endpoint outright */
            if (state.notBefore > at) {
                waitMs = Math.max(waitMs, state.notBefore - at);
            }

            if (waitMs <= 0) {
                state.starts.push(at);
                return;
            }

            await sleep(Math.min(waitMs + 1, 60000));
        }
    }


    /* A 429 came back: block the endpoint for retryAfterMs (default 15 s). */
    function defer(key, retryAfterMs) {

        const ms = Math.max(0, Number(retryAfterMs) || 0);

        if (ms <= 0) {
            return;
        }

        const state = stateOf(key);

        state.notBefore =
            Math.max(state.notBefore, now() + ms);
    }


    function reset() {
        windows.clear();
    }


    return { acquire, defer, reset };
}


const limiter = createRateLimiter();


module.exports = {
    createRateLimiter,
    limiter
};
