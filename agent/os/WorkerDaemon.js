"use strict";

const fs = require("node:fs");
const path = require("node:path");
const settings = require("../config");
const queue = require("./TaskStore");
const { ContractError } = require("./Contracts");
const { workOnce } = require("./TaskRunner");
const { requireReady } = require("./StoreGuard");
const { observeWorker } = require("./WorkerObservation");
const { launchOptions } = require("./ManifestWorkerAdapter");
const { nextDelay, MIN_TICK_MS, IDLE_CHECK_MS } = require("./QueueWake");
const MIN_LOCK_RETRY_MS = 350;

function daemonParallelism() {
    const raw = settings.get("AGENT_OS_VALIDATOR_MAX_PARALLEL");
    return ["1", "2", "3", "4"].includes(raw) ? Number(raw) : null;
}

// Only the fixed manifest validator can run in a slot. No tool name,
// executable, plugin, provider, URL or workspace is an eligible task kind.
function watchQueue(root, { onOutcome = () => {}, onObservationError } = {}) {
    requireReady(root);
    if (!fs.statSync(root).isDirectory()) throw new Error("Expected an initialized private Agent OS directory.");
    const parallelism = daemonParallelism();
    if (parallelism === null) throw new ContractError("OS_WORKER_INVALID_PARALLELISM", "Set the manifest validator daemon parallelism to a whole number from 1 to 4. No task was claimed.");
    launchOptions(); // Do not advertise readiness without a required launcher.
    const observe = observeWorker(root, { onError: onObservationError });
    let timer;
    let alarm = Infinity;
    let active = 0;
    let running = 0;
    let peakInFlight = 0;
    let stopping = false;
    let stopError;
    let retryAfter = 0;
    let watcher;
    let resolveStopped;
    let rejectStopped;
    const stopped = new Promise((resolve, reject) => { resolveStopped = resolve; rejectStopped = reject; });

    function finishStop() {
        if (stopping && !active) {
            if (stopError) rejectStopped(stopError);
            else resolveStopped();
        }
    }

    function stop(error) {
        if (!stopping) {
            stopping = true;
            clearTimeout(timer);
            watcher?.close();
        }
        stopError ??= error;
        finishStop();
    }

    function arrange(since) {
        if (stopping || active >= parallelism) return;
        const at = Date.now();
        const delay = Math.min(IDLE_CHECK_MS, Math.max(MIN_TICK_MS, since, retryAfter - at));
        const next = at + delay;
        if (timer && alarm <= next) return;
        clearTimeout(timer);
        alarm = next;
        timer = setTimeout(tick, delay);
    }

    function handleError(error) {
        if (error.code === "RUN_LOCKED") retryAfter = Date.now() + MIN_LOCK_RETRY_MS;
        else stop(error);
    }

    async function processSlot() {
        let claimed = false;
        active++;
        try {
            const result = await workOnce(root, { includeOutcome: true, onClaim: () => {
                running++;
                peakInFlight = Math.max(peakInFlight, running);
                claimed = true;
            } });
            if (result) onOutcome(result);
        } catch (error) { handleError(error); }
        finally {
            if (claimed) running--;
            active--;
            if (stopping) finishStop();
            else arrange(MIN_TICK_MS);
        }
    }

    function tick() {
        timer = null;
        alarm = Infinity;
        if (stopping || active >= parallelism) return;
        let delay = IDLE_CHECK_MS;
        try {
            let wake = queue.nextWake(root);
            while (!stopping && active < parallelism && wake.at !== null && wake.at <= Date.now() && retryAfter <= Date.now()) {
                // workOnce claims synchronously before its first IPC await.
                // Re-read wake state so the same due row is not scheduled twice.
                void processSlot();
                wake = queue.nextWake(root);
            }
            if (!stopping) observe({ configured: parallelism, inUse: running, peakObserved: peakInFlight });
            delay = nextDelay(wake, Date.now());
        } catch (error) {
            handleError(error);
            delay = MIN_LOCK_RETRY_MS;
        } finally { arrange(delay); }
    }

    // File-change notification accelerates the check. Disk eligibility and
    // expiry remain authoritative if a notification is missed or coalesced.
    try {
        watcher = fs.watch(path.resolve(root), (_, file) => {
            if (file === null || file === "tasks.json") arrange(MIN_TICK_MS);
        });
        watcher.on("error", () => { watcher.close(); watcher = null; });
    } catch (error) {
        if (!["ENOSPC", "ENOSYS", "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "EPERM"].includes(error.code)) throw error;
    }
    arrange(MIN_TICK_MS);
    return { stop, stopped, stats: () => ({ parallelism, peakInFlight }) };
}

module.exports = { watchQueue, daemonParallelism };
