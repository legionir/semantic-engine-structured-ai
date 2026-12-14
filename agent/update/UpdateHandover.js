"use strict";

/*
|--------------------------------------------------------------------------
| Self-update: the last two steps (UpdateManager)
|--------------------------------------------------------------------------
|
| drain()    new tasks are refused (UpdateManager.refuses) until nothing
|            runs; with stop_running the running tasks are stopped first.
|            Gives up after UPDATE_DRAIN_TIMEOUT_S: nothing has changed.
| restart()  the point of no return: everything that can fail is done,
|            the state file says what to switch, the server closes, and
|            the switch happens with no server running (UpdateSwap).
*/

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const BestEffort = require("../runtime/BestEffort");
const Swap = require("./UpdateSwap");

const TIMING = Object.freeze({ pollMs: 1000, stopGraceMs: 60000, closeMs: 10000, supervisorMs: 5000 });


/* until nothing runs; with stopRunning, the running tasks are stopped first */
async function drain(manager, job) {

    manager.phase("waiting", "for the running tasks to finish");
    manager.hooks.hold?.();

    const limitMs = Number(manager.setting("UPDATE_DRAIN_TIMEOUT_S", 900)) * 1000;
    const started = Date.now();
    let stopped = false;

    for (;;) {
        if (job.cancelled) throw Object.assign(new Error("cancelled"), { cancelled: true });

        const work = manager.hooks.work ? manager.hooks.work() : { running: 0, queued: 0 };

        if (JSON.stringify(work) !== JSON.stringify(job.work)) {
            job.work = work;
            manager.emit();
        }

        if (work.running === 0 && work.queued === 0 && (stopped || !work.discussions)) return;

        if (job.stop_running && !stopped) {
            stopped = true;
            manager.hooks.cancelAll?.("the server is updating");
        }

        const waited = Date.now() - started;

        if (waited > (stopped ? TIMING.stopGraceMs : limitMs)) {
            throw new Error(`${work.running} task(s) still running after ${Math.round(waited / 60000)} min; try again, or choose to stop them`);
        }

        await new Promise(resolve => setTimeout(resolve, TIMING.pollMs));
    }
}


/* the point of no return: say what to switch, close, and hand over */
async function restart(manager, job, plan, previous) {

    const mode = manager.restartMode();
    const handle = manager.attached;

    const child = mode === "spawn" ? await prepareSupervisor(manager, job, plan, handle) : null;
    try {
        if (job.cancelled) throw Object.assign(new Error("cancelled"), { cancelled: true });
        manager.phase("restarting", mode === "exit" ? "the service manager starts it again" : "a new process starts it");
        await manager.hooks.pause?.();

        const kept = plan ? null : previous;
        Swap.writeState(manager.install, { id: job.id, kind: job.kind, status: "restarting", mode, boots: 0, plan, selected_commit: job.selected_commit, applied_commit: null, ...(kept ? { previous: kept } : {}), at: Date.now() });
        if (child) await new Promise((resolve, reject) => child.send({ id: job.id, start: true }, error => error ? reject(error) : resolve()));

        await Promise.race([BestEffort.settle(Promise.resolve().then(() => handle.close())), new Promise(resolve => setTimeout(resolve, TIMING.closeMs))]);

        if (child) {
            child.unref();
            handle.exit(0);
            return;
        }
    } catch (error) {
        if (child?.connected) child.disconnect();
        const state = Swap.readState(manager.install);
        if (state?.id === job.id && state.status === "restarting") {
            Swap.writeState(manager.install, { ...state, status: "failed", error: error.message, finished_at: Date.now() });
        }
        throw error;
    }

    if (plan) {
        try {
            Swap.apply(manager.install, plan);
        } catch (error) {
            Swap.patchState(manager.install, { status: "failed", error: `the new version could not be put in place: ${error.message}`, finished_at: Date.now() });
        }
    }

    handle.exit(Swap.RESTART_EXIT_CODE);
}


/* Confirm the detached supervisor can start before closing the serving process. */
async function prepareSupervisor(manager, job, plan, handle) {
    const supervisor = supervisorJob(manager, job, plan, handle);
    const child = spawn(process.execPath, supervisor.args, {
        cwd: manager.install, env: supervisor.env, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true
    });
    try {
        await new Promise((resolve, reject) => {
            const clean = () => {
                clearTimeout(timer);
                child.off("exit", exit);
                child.off("message", message);
                child.off("error", fail);
            };
            const fail = error => { clean(); reject(error); };
            const exit = code => fail(new Error(`restart supervisor exited before handoff (${code})`));
            const message = value => {
                if (value?.id !== job.id || value?.ready !== true) return;
                clean();
                resolve();
            };
            const timer = setTimeout(() => fail(new Error("restart supervisor did not report ready")), TIMING.supervisorMs);
            child.on("error", error => manager.log("error", `restart supervisor: ${error.message}`));
            child.once("error", fail);
            child.on("exit", exit);
            child.on("message", message);
        });
        return child;
    } catch (error) {
        if (child.connected) child.disconnect();
        if (child.pid && child.exitCode === null) child.kill();
        throw error;
    }
}


/* the supervisor's files, the old code copied: { args, env } to start it with */
function supervisorJob(manager, job, plan, handle) {

    const bin = path.join(Swap.dirOf(manager.install), "bin");
    const jobFile = path.join(bin, `job-${job.id}.json`);

    fs.mkdirSync(bin, { recursive: true });

    for (const file of ["UpdateSwap.js", "UpdateConfirmation.js", "restart-supervisor.js"]) {
        fs.copyFileSync(path.join(__dirname, file), path.join(bin, file));
    }

    fs.writeFileSync(jobFile, JSON.stringify({
        install: manager.install,
        id: job.id,
        pid: process.pid,
        plan,
        node: process.execPath,
        args: handle.argv,
        cwd: handle.cwd || process.cwd(),
        log: path.join(Swap.dirOf(manager.install), "supervisor.log"),
        server_log: path.join(Swap.dirOf(manager.install), "server.log")
    }));

    /* the same token, so open browsers stay signed in */
    return {
        args: [path.join(bin, "restart-supervisor.js"), jobFile],
        env: { ...process.env, ...(handle.token ? { AGENT_CONSOLE_TOKEN: handle.token } : {}) }
    };
}


module.exports = { TIMING, drain, restart };
