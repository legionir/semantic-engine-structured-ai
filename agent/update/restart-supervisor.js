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
    const child = spawn(job.node, job.args, { cwd: job.cwd, env: process.env, detached: true, stdio: ["ignore", out, out], windowsHide: true });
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


/* started, and confirmed by the new server itself; or why not */
async function confirmed(watched) {

    const deadline = Date.now() + TIMING.confirmMs;

    while (Date.now() < deadline) {
        const state = Swap.readState(job.install);
        if (!state || state.id !== job.id || state.status !== "restarting") return null;
        if (watched.exited) return `the new server exited (${watched.exited}) before it was up${serverError()}`;
        await sleep(TIMING.pollMs);
    }

    return "the new server did not come up within 3 minutes";
}


async function main() {

    log(`waiting for pid ${job.pid} to exit`);

    for (let waited = 0; alive(job.pid) && waited < TIMING.exitMs; waited += TIMING.pollMs) await sleep(TIMING.pollMs);

    if (alive(job.pid)) {
        log("the old server did not exit; nothing was changed");
        Swap.patchState(job.install, { status: "failed", error: "the old server did not exit", finished_at: Date.now() });
        return;
    }

    if (job.plan) {
        try {
            Swap.apply(job.install, job.plan);
            log(`switched to ${job.plan.to.commit}`);
        } catch (error) {
            log(`the switch failed: ${error.message}`);
            Swap.patchState(job.install, { status: "failed", error: `the new version could not be put in place: ${error.message}`, finished_at: Date.now() });
            start();
            return;
        }
    }

    let watched = start();
    let failure = await confirmed(watched);

    if (failure && !job.plan) {
        /* a plain restart has nothing to go back to: one more try */
        log(`${failure}; trying once more`);
        if (!watched.exited) stop(watched.child);
        await sleep(2000);
        watched = start();
        failure = await confirmed(watched);
        if (failure) Swap.patchState(job.install, { status: "failed", error: failure, finished_at: Date.now() });
    } else if (failure) {
        log(failure);
        if (!watched.exited) stop(watched.child);
        await sleep(500);
        try {
            Swap.rollback(job.install, job.plan);
            Swap.patchState(job.install, { status: "rolled_back", error: failure, finished_at: Date.now() });
            log(`rolled back to ${job.plan.from.commit}`);
        } catch (error) {
            Swap.patchState(job.install, { status: "failed", error: `${failure}; the rollback failed too: ${error.message}`, finished_at: Date.now() });
            log(`the rollback failed: ${error.message}`);
        }
        start();
    }

    log(failure ? "finished after a failure" : "the server is up");
}


main().catch(error => {
    log(`supervisor failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
