"use strict";

/*
|--------------------------------------------------------------------------
| Retry Controller (EXECUTION_PLAN Phase 16)
|--------------------------------------------------------------------------
|
| Transient endpoint retries (status/backoff) and the malformed-answer
| budget the iteration loop uses to hand a bad response back to the model.
|--------------------------------------------------------------------------
*/

const { host } = require("./engineContext");
const { logs } = require("./LogStore");


function isRetryableStatus(status) {

    return (
        status === 408 ||
        status === 409 ||
        status === 425 ||
        status === 429 ||
        status >= 500
    );
}


function retryDelayMs(attempt, retryAfterHeader) {

    if (retryAfterHeader) {

        const seconds =
            Number(retryAfterHeader);

        if (Number.isFinite(seconds)) {

            return Math.min(
                seconds * 1000,
                30000
            );
        }
    }

    const backoff =
        host().settings.get("RETRY_BASE_MS") * Math.pow(2, attempt - 1);

    return Math.min(
        backoff + Math.floor(Math.random() * host().settings.get("RETRY_BASE_MS")),
        30000
    );
}


function noteMalformed(progress, error) {

    if (progress.malformedCode !== error.code) {
        progress.malformed = 0;
        progress.malformedCode = error.code;
    }

    progress.malformed = (progress.malformed || 0) + 1;

    const limit =
        host().settings.get("MAX_MALFORMED_RESPONSES");

    const maximumAttempts =
        limit + 1;

    return {
        attempt: progress.malformed,
        limit,
        maximumAttempts,
        retriesLeft: Math.max(0, maximumAttempts - progress.malformed),
        stopped: progress.malformed > limit
    };
}


function clearMalformed(progress) {

    progress.malformed = 0;
    progress.malformedCode = null;
}


function abortableSleep(delay, runHost) {

    const run = typeof runHost.currentRun === "function" ? runHost.currentRun() : null;
    const signal = run && run.controller ? run.controller.signal : null;

    if ((typeof runHost.isRunCancelled === "function" && runHost.isRunCancelled()) || (signal && signal.aborted)) {
        const aborted = new Error("Model request aborted: run cancelled");
        aborted.retryable = false;
        return Promise.reject(aborted);
    }

    return new Promise((resolve, reject) => {

        let timer = null;

        const onAbort = () => {
            if (timer !== null) clearTimeout(timer);
            const aborted = new Error("Model request aborted: run cancelled");
            aborted.retryable = false;
            reject(aborted);
        };

        if (signal && typeof signal.addEventListener === "function") {
            signal.addEventListener("abort", onAbort, { once: true });
        }

        timer = setTimeout(() => {
            if (signal && typeof signal.removeEventListener === "function") {
                signal.removeEventListener("abort", onAbort);
            }
            resolve();
        }, delay);
    });
}


/*
| A retry after the repetition guard cut an answer is not a blind replay:
| the same input tends to fall into the same loop, so the model is told,
| in one short line, why its previous answer was stopped.
*/
const REPETITION_NOTE = Object.freeze({
    role: "user",
    content: "[runtime] Your previous answer was stopped because it kept repeating the same text. Answer again, concisely, without repeating yourself; if the output is long, split it into smaller steps."
});


function withRepetitionNote(options, error) {

    if (!error || error.repetition !== true || !Array.isArray(options.messages)) return options;
    if (options.messages.at(-1)?.content === REPETITION_NOTE.content) return options;

    return { ...options, messages: [...options.messages, { ...REPETITION_NOTE }] };
}


async function callAI(options) {

    const h = host();

    let lastError;

    for (
        let attempt = 1;
        attempt <= h.settings.get("MAX_REQUEST_RETRIES") + 1;
        attempt++
    ) {

        try {

            return await h.sendAgentRequest(withRepetitionNote(options, lastError));

        } catch (error) {

            lastError = error;

            const retryable =
                error.retryable === true;

            if (
                !retryable ||
                attempt > h.settings.get("MAX_REQUEST_RETRIES")
            ) {
                if (retryable && attempt > 1) {
                    logs.error("ai", `AI request gave up after ${attempt} attempts: ${String(error.message).slice(0, 300)}`, {
                        scope: options.scope || "main_agent",
                        attempts: attempt,
                        status: error.status
                    });
                }
                throw error;
            }

            const delay =
                retryDelayMs(
                    attempt,
                    error.retryAfter
                );

            if (h.runRemainingMs() <= delay) {

                logs.error("ai", `AI request failed and the run budget leaves no time to retry: ${String(error.message).slice(0, 300)}`, {
                    scope: options.scope || "main_agent",
                    attempt,
                    status: error.status
                });

                throw new Error(
                    `${error.message} (no time left in the run budget to retry)`
                );
            }

            h.logLine(
                options.scope,
                `Request failed (${
                    error.message.slice(0, 120)
                }); retrying in ${delay} ms [attempt ${
                    attempt
                }/${h.settings.get("MAX_REQUEST_RETRIES")}]`
            );

            logs.warn("ai", `Retrying AI request in ${delay} ms (attempt ${attempt}/${h.settings.get("MAX_REQUEST_RETRIES")}): ${String(error.message).slice(0, 200)}`, {
                scope: options.scope || "main_agent",
                attempt,
                delay_ms: delay,
                status: error.status
            });

            await abortableSleep(delay, h);
        }
    }

    throw lastError;
}


module.exports = {
    isRetryableStatus,
    retryDelayMs,
    noteMalformed,
    clearMalformed,
    withRepetitionNote,
    callAI
};
