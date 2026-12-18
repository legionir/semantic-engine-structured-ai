"use strict";

const { fork } = require("node:child_process");
const path = require("node:path");
const processEnvironment = require("../config/ProcessEnvironment");
const { validate } = require("./Contracts");
const { activeAttempt, digestManifest } = require("./TaskHistory");
const { workerLaunch } = require("./WorkerKernelLimits");

const workerPath = path.join(__dirname, "ManifestWorker.js");
const limits = Object.freeze({ deadlineMs: 2500, heartbeatMs: 1000, oldSpaceMiB: 64, semiSpaceMiB: 4 });
const childArgs = Object.freeze([`--max-old-space-size=${limits.oldSpaceMiB}`, `--max-semi-space-size=${limits.semiSpaceMiB}`]);

function launchOptions() { return workerLaunch(childArgs, workerPath); }

function execute(task, renew, start = fork, launch = launchOptions()) {
    const input = validate("workerRequest", { schemaVersion: 1, taskId: task.id,
        attemptId: activeAttempt(task).id, kind: task.kind, worker: task.lease.worker,
        attempt: task.attempt, manifest: task.manifest });
    const expected = digestManifest(input.manifest);
    const env = {};
    const systemRoot = process.platform === "win32" ? processEnvironment.read("SystemRoot") : undefined;
    if (systemRoot) env.SystemRoot = systemRoot;

    return new Promise((resolve, reject) => {
        // Never derive the entry point, working directory, executable args, or
        // process environment from the queue. This adapter validates data only.
        const child = start(workerPath, [], { cwd: __dirname, stdio: ["ignore", "ignore", "ignore", "ipc"], env, ...launch });
        let reply = null;
        let stopped = false;
        let controlError = null;

        function abort(error = null) {
            if (stopped) return;
            stopped = true;
            controlError = error;
            clearInterval(pulse);
            // No successful outcome or replacement claim until this child is reaped.
            if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }

        const deadline = setTimeout(abort, limits.deadlineMs);
        const pulse = setInterval(() => {
            try { if (!renew()) abort(); }
            catch (error) {
                // A busy writer did not renew the lease. Do not assume ownership after expiry.
                if (error.code !== "RUN_LOCKED") abort(error);
            }
        }, limits.heartbeatMs);

        child.on("error", () => abort());
        child.on("disconnect", () => { if (!reply) abort(); });
        child.once("close", code => {
            clearTimeout(deadline);
            clearInterval(pulse);
            if (controlError) reject(controlError);
            else resolve(!stopped && code === 0 ? reply : null);
        });
        child.on("message", message => {
            if (stopped) return;
            if (reply) { abort(); return; }
            try {
                validate("workerReply", message);
                if (message.taskId !== input.taskId || message.attemptId !== input.attemptId || message.attempt !== input.attempt ||
                    message.worker !== input.worker || message.digest !== expected || message.valid !== true) {
                    abort();
                    return;
                }
                reply = { attemptId: input.attemptId, digest: expected, ...(message.metrics ? { metrics: message.metrics } : {}) };
            } catch (error) {
                abort(error.code === "OS_INVALID_CONTRACT" ? null : error);
            }
        });
        try { child.send(input, error => { if (error) abort(); }); }
        catch { abort(); } // A synchronous send error is a failed child attempt.
    });
}

module.exports = { execute, launchOptions, limits };
