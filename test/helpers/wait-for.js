"use strict";

/*
|--------------------------------------------------------------------------
| Wait for a state, not for a time (plan T5)
|--------------------------------------------------------------------------
|
| A fixed sleep is either too short on a slow machine (a flaky failure)
| or longer than needed everywhere else. waitFor polls the condition and
| resolves as soon as it holds, failing with the label after timeoutMs.
|--------------------------------------------------------------------------
*/

async function waitFor(check, { label = "the condition", timeoutMs = 10000, intervalMs = 10 } = {}) {

    const deadline = Date.now() + timeoutMs;

    for (;;) {
        if (await check()) return;
        if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
}


module.exports = { waitFor };
