"use strict";

/*
|--------------------------------------------------------------------------
| Wait for a state, not for a time (plan T5)
|--------------------------------------------------------------------------
|
| A fixed sleep is either too short on a slow machine (a flaky failure)
| or longer than needed everywhere else. waitFor polls the condition and
| resolves as soon as it holds, failing with the label after timeoutMs.
|
| Every deadline is multiplied by TEST_TIME_SCALE (default 1). A deadline
| only bounds how long a wait may take before it counts as a failure; a
| deliberately slowed environment (the nightly suite slows every git call)
| raises the scale so its waits keep their meaning. A passing wait returns
| as soon as its state holds, whatever the scale.
|--------------------------------------------------------------------------
*/

function timeScale() {

    const value = Number(process.env.TEST_TIME_SCALE);

    return Number.isFinite(value) && value > 1 ? value : 1;
}


function scaled(ms) {
    return Math.round(ms * timeScale());
}


async function waitFor(check, { label = "the condition", timeoutMs = 10000, intervalMs = 10 } = {}) {

    const budget = scaled(timeoutMs);
    const deadline = Date.now() + budget;

    for (;;) {
        if (await check()) return;
        if (Date.now() > deadline) throw new Error(`timed out after ${budget} ms waiting for ${label}`);
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
}


module.exports = { waitFor, scaled, timeScale };
