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
| fallback for every role; 0 disables the limiter. The key is the
| resolved provider endpoint (never a shared placeholder), waiters are
| served first-in first-out, and a wait is cancellable (AbortSignal).
|--------------------------------------------------------------------------
*/


function abortError(signal) {

    const reason = signal && signal.reason;
    const error = new Error(
        `rate-limit wait cancelled${reason && reason.message ? `: ${reason.message}` : ""}`
    );
    error.name = "AbortError";
    error.code = "aborted";
    return error;
}


/* the promise, or a rejection as soon as the signal aborts */
function abortable(promise, signal) {

    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError(signal));

    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError(signal));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            value => { signal.removeEventListener("abort", onAbort); resolve(value); },
            error => { signal.removeEventListener("abort", onAbort); reject(error); }
        );
    });
}


function defaultSleep(ms, signal) {

    return new Promise(resolve => {
        const timer = setTimeout(done, ms);
        function done() {
            if (signal) signal.removeEventListener("abort", done);
            clearTimeout(timer);
            resolve();
        }
        /* an abort ends the timer at once; abortable() rejects the wait */
        if (signal) signal.addEventListener("abort", done, { once: true });
    });
}


function createRateLimiter({
    now = () => Date.now(),
    sleep = defaultSleep
} = {}) {

    const windows = new Map();


    function stateOf(key) {

        if (!windows.has(key)) {
            windows.set(key, { starts: [], notBefore: 0, tail: null, waiting: 0 });
        }

        return windows.get(key);
    }


    /*
    | Resolves when the endpoint has a free slot under its rpm and records
    | the request start. rpm <= 0 (or not a number) disables the gate.
    |
    | Waiters on one endpoint are served FIFO: each waits for the one
    | queued before it, so a late arrival can never take the slot of a
    | request that has been waiting longer. options.signal cancels the
    | wait (a cancelled run does not sit out a 60 s window): the promise
    | rejects with an AbortError and the queue moves on without it.
    */
    async function acquire(key, rpm, { signal } = {}) {

        if (!Number.isFinite(rpm) || rpm <= 0) {
            return;
        }

        if (signal && signal.aborted) {
            throw abortError(signal);
        }

        const limit = Math.floor(rpm);
        const state = stateOf(key);

        const previous = state.tail || Promise.resolve();
        let release;
        const turn = new Promise(resolve => { release = resolve; });
        state.tail = turn;
        state.waiting++;

        try {

            /* FIFO: our turn starts when the request queued before us
               took its slot (or gave up) */
            await abortable(previous, signal);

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

                await abortable(Promise.resolve(sleep(Math.min(waitMs + 1, 60000), signal)), signal);
            }

        } finally {

            state.waiting--;

            /* the next waiter goes only after the one before us is done,
               even when we leave early (cancelled), so order holds */
            previous.then(release, release);

            if (state.tail === turn) {
                turn.then(() => { if (state.tail === turn) state.tail = null; });
            }
        }
    }


    /* how many requests wait for a slot on this endpoint */
    function pending(key) {

        return windows.has(key) ? windows.get(key).waiting : 0;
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


    return { acquire, defer, reset, pending };
}


const limiter = createRateLimiter();


module.exports = {
    createRateLimiter,
    limiter
};
