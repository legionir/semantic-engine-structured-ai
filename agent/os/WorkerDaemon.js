"use strict";

const fs = require("fs");
const path = require("path");
const queue = require("./TaskStore");
const { workOnce } = require("./TaskRunner");
const { requireReady } = require("./StoreGuard");
const { observeWorker } = require("./WorkerObservation");
const { launchOptions } = require("./ManifestWorkerAdapter");

const { nextDelay, MIN_TICK_MS, IDLE_CHECK_MS } = require("./QueueWake");
const MIN_LOCK_RETRY_MS = 350;

// Only this trusted manifest validator can be dispatched. No tool name, executable,
// plugin, provider, URL or workspace is accepted as a task kind by TaskStore.
function watchQueue(root, { onOutcome = () => {}, onObservationError } = {}) {
    requireReady(root);
    if (!fs.statSync(root).isDirectory()) throw new Error("Expected an initialized private Agent OS directory.");
    launchOptions(); // Do not advertise readiness without a required launcher.
    const observe = observeWorker(root, { onError: onObservationError });
    let timer;
    let alarm = Infinity;
    let active = false;
    let stopping = false;
    let retryAfter = 0;
    let watcher;
    let resolveStopped;
    let rejectStopped;
    const stopped = new Promise((resolve, reject) => { resolveStopped = resolve; rejectStopped = reject; });

    function stop(error) {
        if (stopping) return;
        stopping = true;
        clearTimeout(timer);
        watcher?.close();
        if (error) rejectStopped(error);
        else if (!active) resolveStopped();
    }

    function arrange(since) {
        if (stopping) return;
        const at = Date.now();
        const delay = Math.min(IDLE_CHECK_MS, Math.max(MIN_TICK_MS, since, retryAfter - at));
        const next = at + delay;
        if (timer && alarm <= next) return;
        clearTimeout(timer);
        alarm = next;
        timer = setTimeout(tick, delay);
    }

    async function tick() {
        timer = null;
        alarm = Infinity;
        if (stopping || active) return;
        active = true;
        let delay = IDLE_CHECK_MS;
        try {
            let wake = queue.nextWake(root);
            observe();
            if (wake.at !== null && wake.at <= Date.now()) {
                const result = await workOnce(root, { includeOutcome: true });
                if (result) onOutcome(result);
                wake = queue.nextWake(root);
            }
            retryAfter = 0;
            delay = nextDelay(wake, Date.now());
        } catch (error) {
            if (error.code === "RUN_LOCKED") {
                retryAfter = Date.now() + MIN_LOCK_RETRY_MS;
                delay = MIN_LOCK_RETRY_MS;
            } else stop(error);
        } finally {
            active = false;
            if (stopping) resolveStopped();
            else arrange(delay);
        }
    }

    // A file-change notification accelerates a check, and the persisted due/lease
    // state is always re-read. Missing a notification cannot lose queued work.
    try {
        watcher = fs.watch(path.resolve(root), (_, file) => {
            if (!active && (file === null || file === "tasks.json")) arrange(MIN_TICK_MS);
        });
        watcher.on("error", () => { watcher.close(); watcher = null; });
    } catch (error) {
        if (!["ENOSPC", "ENOSYS", "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "EPERM"].includes(error.code)) throw error;
    }
    arrange(MIN_TICK_MS);
    return { stop, stopped };
}

module.exports = { watchQueue };
