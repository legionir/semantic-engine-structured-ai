"use strict";

const MIN_TICK_MS = 80;
const NORMAL_CHECK_MS = 2500;
const IDLE_CHECK_MS = 5000;

// Only persisted eligibility is authoritative. Do not promote a held task,
// infer a dependency event, or reuse a failed attempt's former deadline.
function nextWake(rows) {
    let next = null;
    let held = false;
    for (const row of rows) {
        if (row.status === "blocked" || row.status === "paused") held = true;
        const wake = taskWake(row);
        if (wake && (!next || wake.at < next.at)) next = wake;
    }
    return next ?? { at: null, taskId: null, wakeId: null, reason: held ? "held" : "idle" };
}

function taskWake(row) {
    if (row.status === "running") return { at: row.lease.until, taskId: row.id, wakeId: row.attempts.at(-1).id,
        reason: "lease-expiry" };
    if (row.status !== "queued") return null;
    const last = row.attempts.at(-1);
    const operatorWake = row.attempt === 0 && row.lastWake?.at === row.readyAt;
    return { at: row.readyAt, taskId: row.id, wakeId: operatorWake ? row.lastWake.id : last?.id ?? row.id,
        reason: operatorWake ? row.lastWake.reason : row.attempt > 0 ? "retry-or-resume" : "ready-at" };
}

function nextDelay(wake, now) {
    if (wake.at === null) return IDLE_CHECK_MS;
    const ceiling = wake.reason === "retry-or-resume" ? IDLE_CHECK_MS : NORMAL_CHECK_MS;
    return Math.min(ceiling, Math.max(MIN_TICK_MS, wake.at - now));
}

module.exports = { nextWake, taskWake, nextDelay, MIN_TICK_MS, IDLE_CHECK_MS };
