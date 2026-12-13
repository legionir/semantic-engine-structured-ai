"use strict";

/*
|--------------------------------------------------------------------------
| Restart supervisor (spawn mode)
|--------------------------------------------------------------------------
|
| When nothing restarts the console for it (no systemd, no pm2), the old
| server starts this script, detached, and exits. It runs from a copy in
| .update/bin, beside a copy of UpdateSwap.js: the old version's code,
| whatever the new one contains.
|
|   1. wait for the old server to exit (its port is free then);
|   2. switch to the new version (the plan), if this is an update;
|   3. start the server again with the same command line and environment;
|   4. wait until it confirms (UpdateSwap.confirm, 15 s after it listens);
|      if it exits first, or nothing is confirmed in 3 minutes, stop it,
|      roll back and start the old version again.
|
| argv[2] is a job file: { install, id, pid, plan, node, args, cwd, log,
| server_log }.
*/

const fs = require("fs");
const { spawn } = require("child_process");
const Swap = require("./UpdateSwap");
const { confirmationStatus } = require("./UpdateConfirmation");

const TIMING = Object.freeze({ exitMs: 60000, confirmMs: 180000, pollMs: 250 });

const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));


function log(line) {

    try {
        fs.appendFileSync(job.log, `${new Date().toISOString()} ${line}\n`);
        return true;
    } catch {
        return false; /* nowhere to write: the state file still says what happened */
    }
}


function alive(pid) {

    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}


const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));


function start() {

    const out = fs.openSync(job.server_log, "a");
    let child;
    try {
        child = spawn(job.node, job.args, { cwd: job.cwd, env: process.env, detached: true, stdio: ["ignore", out, out], windowsHide: true });
    } finally {
        fs.closeSync(out);
    }
    const watched = { child, exited: null };

    child.on("exit", code => {
        watched.exited = code === null ? "a signal" : `code ${code}`;
    });
    child.on("error", error => {
        watched.exited = error.message;
    });
    child.unref();
    log(`started pid ${child.pid}: ${job.node} ${job.args.join(" ")}`);

    return watched;
}


function signal(target) {

    try {
        process.kill(target, "SIGKILL");
        return true;
    } catch {
        return false; /* no such group, or already gone */
    }
}


function stop(child) {

    if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return;

    /* its process group first; no group (Windows): the process */
    for (const target of [-child.pid, child.pid]) {
        if (signal(target)) return;
    }
}


/* the error line the new server printed, if any */
function serverError() {

    try {
        const text = fs.readFileSync(job.server_log, "utf8").slice(-4000);
        const line = text.split("\n").map(item => item.trim()).reverse().find(item => /\b\w*Error\b|^agent:/.test(item) && !/^at /.test(item));
        return line ? `: ${line.slice(0, 300)}` : "";
    } catch {
        return "";
    }
}


/* Started, and confirmed by the new server itself; or why not. */
async function confirmed(watched) {

    const deadline = Date.now() + TIMING.confirmMs;

    while (Date.now() < deadline) {
        if (watched.exited) return { status: "failed", reason: `the new server exited (${watched.exited}) before it was up${serverError()}` };
        const outcome = confirmationStatus(Swap.readState(job.install), job.id);
        if (outcome.status === "done") {
            if (!alive(watched.child.pid)) return { status: "failed", reason: "the new server is not running" };
            if (job.plan) {
                try {
                    if (Swap.git(job.install, ["rev-parse", "HEAD"]) !== job.plan.to.commit) {
                        return { status: "failed", reason: "the running installation does not match the expected commit" };
                    }
                } catch (error) {
                    return { status: "failed", reason: `the running commit could not be verified: ${error.message}` };
                }
            }
            return outcome;
        }
        if (outcome.status !== "waiting") return outcome;
        await sleep(TIMING.pollMs);
    }

    return { status: "failed", reason: "the new server did not come up within 3 minutes" };
}


function writeOutcome(original, patch) {
    const current = Swap.readState(job.install);
    if (current?.id && current.id !== job.id) return false;
    Swap.writeState(job.install, { ...original, ...current, ...patch, finished_at: Date.now() });
    return true;
}


/* Wait until the old process has verified that the supervisor is ready and
   committed the handoff. Direct non-IPC launches are used by local fixtures. */
async function handoff() {
    if (!job.id || !Number.isSafeInteger(job.pid) || job.pid <= 0 || !job.node || !Array.isArray(job.args)) throw new Error("invalid restart job");
    fs.accessSync(job.node, fs.constants.X_OK);
    if (!fs.statSync(job.cwd).isDirectory()) throw new Error("invalid restart working directory");
    fs.closeSync(fs.openSync(job.log, "a"));
    fs.closeSync(fs.openSync(job.server_log, "a"));
    if (!process.send) return true;
    return new Promise(resolve => {
        process.once("disconnect", () => resolve(false));
        process.once("message", message => {
            resolve(message?.id === job.id && message?.start === true);
            if (process.connected) process.disconnect();
        });
        process.send({ ready: true, id: job.id });
    });
}


async function main() {

    if (!await handoff()) return;
    const original = Swap.readState(job.install);
    if (confirmationStatus(original, job.id).status !== "waiting") throw new Error("the active restart job was not recorded");

    log(`waiting for pid ${job.pid} to exit`);

    for (let waited = 0; alive(job.pid) && waited < TIMING.exitMs; waited += TIMING.pollMs) await sleep(TIMING.pollMs);

    if (alive(job.pid)) {
        log("the old server did not exit; nothing was changed");
        writeOutcome(original, { status: "failed", error: "the old server did not exit" });
        return;
    }

    if (confirmationStatus(Swap.readState(job.install), job.id).status !== "waiting") {
        throw new Error("the restart state changed before the switch");
    }

    if (job.plan) {
        try {
            Swap.apply(job.install, job.plan);
            log(`switched to ${job.plan.to.commit}`);
        } catch (error) {
            log(`the switch failed: ${error.message}`);
            writeOutcome(original, { status: "failed", error: `the new version could not be put in place: ${error.message}` });
            start();
            return;
        }
    }

    let watched = start();
    let outcome = await confirmed(watched);

    if (outcome.status === "failed" && !job.plan && confirmationStatus(Swap.readState(job.install), job.id).status === "waiting") {
        /* a plain restart has nothing to go back to: one more try */
        log(`${outcome.reason}; trying once more`);
        if (!watched.exited) stop(watched.child);
        await sleep(2000);
        watched = start();
        outcome = await confirmed(watched);
    }

    if (outcome.status === "done") {
        if (job.plan && !writeOutcome(original, { applied_commit: job.plan.to.commit })) {
            log("the restart state changed after confirmation; leaving the newer job alone");
            return;
        }
        log("the server is up");
        return;
    }
    if (outcome.status === "superseded") {
        log(`${outcome.reason}; leaving the newer job alone`);
        return;
    }
    log(outcome.reason);
    if (!job.plan) {
        writeOutcome(original, { status: "failed", error: outcome.reason });
        return;
    }

    if (!watched.exited) stop(watched.child);
    await sleep(500);
    if (confirmationStatus(Swap.readState(job.install), job.id).status === "superseded") {
        log("the restart state changed before rollback; leaving the newer job alone");
        return;
    }
    try {
        Swap.rollback(job.install, job.plan);
        writeOutcome(original, { status: "rolled_back", applied_commit: job.plan.from.commit, error: outcome.reason });
        log(`rolled back to ${job.plan.from.commit}`);
    } catch (error) {
        writeOutcome(original, { status: "failed", error: `${outcome.reason}; the rollback failed too: ${error.message}` });
        log(`the rollback failed: ${error.message}`);
    }
    start();
    log("finished after a failure");
}


main().catch(error => {
    log(`supervisor failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
