"use strict";

const BestEffort = require("./BestEffort");

/*
|--------------------------------------------------------------------------
| Run Signal Race
|--------------------------------------------------------------------------
|
| Stop must end a run even when the work it is waiting on ignores the
| run's AbortSignal (an MCP call, a slow search, a third-party tool).
| Once the signal fires, the work gets `waitMs` to settle on its own — a
| tool that honours the signal (terminal_exec kills its process group)
| reports what it was doing — and after that the caller stops waiting and
| fails with `stopError()`. The abandoned promise is left to settle
| quietly; its rejection is never unhandled.
|--------------------------------------------------------------------------
*/

function raceRunSignal(promise, signal, { waitMs = 0, stopError } = {}) {

    if (!signal || typeof signal.addEventListener !== "function") {
        return promise;
    }

    const work = Promise.resolve(promise);

    let onAbort = null;
    let waitTimer = null;

    const stopped = new Promise((resolve, reject) => {

        onAbort = () => {

            waitTimer = setTimeout(() => {

                const error = typeof stopError === "function" ? stopError() : null;

                reject(error instanceof Error ? error : new Error("Run cancelled"));

            }, Math.max(0, Number(waitMs) || 0));
        };

        if (signal.aborted) {
            onAbort();
        } else {
            signal.addEventListener("abort", onAbort, { once: true });
        }
    });

    /* neither losing side may surface as an unhandled rejection */
    BestEffort.observed(stopped);
    BestEffort.observed(work);

    return Promise.race([work, stopped]).finally(() => {

        clearTimeout(waitTimer);
        signal.removeEventListener("abort", onAbort);
    });
}


/* for a tool graph: the AbortSignal of the run it belongs to, and a race
   that abandons a tool ignoring that signal once Stop fires */
function runStopsFor(host) {

    function currentRunSignal() {
        const run = host().currentRun();
        const signal = run && run.controller ? run.controller.signal : null;
        return signal && typeof signal.addEventListener === "function" ? signal : null;
    }

    function untilRunStops(promise, signal, toolName) {
        return raceRunSignal(promise, signal, {
            waitMs: host().settings.get("TOOL_CANCEL_WAIT_MS"),
            stopError: () => {
                try {
                    host().assertRunActive(`tool ${toolName}`);
                } catch (error) {
                    return error;
                }
                return new Error(`Run cancelled: tool ${toolName}`);
            }
        });
    }

    return { currentRunSignal, untilRunStops };
}


module.exports = {
    runStopsFor,
    raceRunSignal
};
