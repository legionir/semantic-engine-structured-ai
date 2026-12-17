"use strict";

/*
|--------------------------------------------------------------------------
| Self-update: switching versions while no server runs
|--------------------------------------------------------------------------
|
| The running server loads many modules on first use, so the files of the
| new version must not appear under it while it still serves. Switching
| happens only once it has closed: right before it exits (systemd, pm2:
| exit mode) or in the restart supervisor after it has exited (spawn mode).
| This file uses Node's built-ins only: spawn mode copies it, beside
| restart-supervisor.js, into .update/bin, so the supervisor runs the OLD
| version's code whatever the new one contains.
|
|   <install>/.update/state.json        the last update: restarting, done,
|                                       rolled_back or failed, with its plan
|   <install>/.update/stage             the new version, prepared and tried
|                                       before anything is switched
|   <install>/.update/node_modules.prev the old dependencies, kept until the
|                                       next update (rollback without npm)
|
| A plan is { from: {commit, branch}, to: {commit, branch}, modules:
| "swap" | "keep" }: the checkout moves to `to` (a branch is moved there,
| or HEAD is detached at a release tag) and, when the dependencies
| changed, the stage's node_modules takes the place of the live one.
|
| The first thing a served console does is bootGuard(): a new version
| that dies before it confirms (15 s after it listens) is started again
| by systemd; on the 4th boot, or when one boot hangs for 3 minutes, the
| plan is rolled back and the process exits so the old version starts.
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const DIR = ".update";
/* restartExitCode: systemd and pm2 restart a process that exits with it (EX_TEMPFAIL) */
const LIMITS = Object.freeze({ boots: 3, confirmMs: 15000, bootDeadlineMs: 180000, gitMs: 120000, restartExitCode: 75 });
const RESTART_EXIT_CODE = LIMITS.restartExitCode;


function dirOf(install) {

    return path.join(install, DIR);
}


function readState(install) {

    try {
        const value = JSON.parse(fs.readFileSync(path.join(dirOf(install), "state.json"), "utf8"));
        return value && typeof value === "object" ? value : null;
    } catch {
        /* no update yet, or a torn file: nothing to resume */
        return null;
    }
}


/* written whole and renamed into place: a crash never leaves half a file */
function writeState(install, value) {

    const file = path.join(dirOf(install), "state.json");
    const temporary = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;

    fs.mkdirSync(dirOf(install), { recursive: true });
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, file);

    return value;
}


function patchState(install, patch) {

    return writeState(install, { ...(readState(install) || {}), ...patch });
}


/*
| git on the installation. This file cannot use agent/tools/git/SafeGit
| (it runs from a copy, without the rest of the code), so it hardens its
| calls the same way: no fsmonitor, no repository hook (an empty hooks
| path), no ext:: remotes, no system configuration, no prompt.
*/
function hardened(install, args) {

    return [
        "-c", "core.fsmonitor=false",
        "-c", `core.hooksPath=${path.join(dirOf(install), "no-hooks")}`,
        "-c", "protocol.ext.allow=never",
        "-c", "advice.detachedHead=false",
        /* the system configuration is left out; Git for Windows keeps core.autocrlf=true there */
        ...(process.platform === "win32" ? ["-c", "core.autocrlf=true"] : []),
        ...args
    ];
}


const GIT_OPTIONS = Object.freeze({ stdio: ["ignore", "pipe", "pipe"], timeout: LIMITS.gitMs, windowsHide: true });


function gitEnv() {

    return { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" };
}


function git(install, args) {

    return execFileSync("git", hardened(install, args), { ...GIT_OPTIONS, cwd: install, encoding: "utf8", env: gitEnv() }).trim();
}


/* a git command whose failure changes nothing: whether it worked */
function gitQuiet(install, args) {

    return spawnSync("git", hardened(install, args), { ...GIT_OPTIONS, cwd: install, stdio: "ignore", env: gitEnv() }).status === 0;
}


/* the checkout at `commit`: its branch moved there, or HEAD detached */
function checkout(install, target) {

    git(install, target.branch
        ? ["checkout", "--quiet", "-B", target.branch, target.commit]
        : ["checkout", "--quiet", "--detach", target.commit]);
}


/* `from` becomes the live node_modules; the live one is kept as .update/<keepAs> */
function swapModules(install, from, keepAs) {

    const live = path.join(install, "node_modules");
    const kept = path.join(dirOf(install), keepAs);

    fs.rmSync(kept, { recursive: true, force: true });

    if (fs.existsSync(live)) fs.renameSync(live, kept);

    try {
        fs.renameSync(from, live);
    } catch (error) {
        if (fs.existsSync(kept)) fs.renameSync(kept, live);
        throw error;
    }
}


/* the switch to the new version; when the dependencies fail to move, the checkout goes back */
function apply(install, plan) {

    checkout(install, plan.to);

    if (plan.modules !== "swap") return;

    try {
        swapModules(install, path.join(dirOf(install), "stage", "node_modules"), "node_modules.prev");
    } catch (error) {
        checkout(install, plan.from);
        throw error;
    }
}


function rollback(install, plan) {

    checkout(install, plan.from);

    const previous = path.join(dirOf(install), "node_modules.prev");

    if (plan.modules === "swap" && fs.existsSync(previous)) {
        swapModules(install, previous, "node_modules.failed");
    }
}


/* the version that failed is put back, and the reason recorded */
function rollBackNow(install, state, reason, log) {

    try {
        rollback(install, state.plan);
        writeState(install, { ...readState(install), status: "rolled_back", applied_commit: state.plan.from.commit, error: reason, finished_at: Date.now() });
        log(`update: ${reason}; rolled back to ${String(state.plan.from.commit).slice(0, 7)}`);
        return true;
    } catch (error) {
        writeState(install, { ...readState(install), status: "failed", error: `${reason}; the rollback failed too: ${error.message}`, finished_at: Date.now() });
        log(`update: ${reason}; the rollback failed: ${error.message}`);
        return false;
    }
}


/* the checkout is where the plan wanted it (a server killed before the switch boots the old files) */
function switched(install, state) {

    if (!state.plan) return true;

    try {
        return git(install, ["rev-parse", "HEAD"]) === state.plan.to.commit;
    } catch {
        return false;
    }
}


/*
| Called first by `--serve`: counts the boots of a version not confirmed
| yet. In spawn mode the supervisor watches and rolls back; here only the
| count is kept.
*/
function bootGuard(install, { exit = code => process.exit(code), log = line => process.stderr.write(`${line}\n`) } = {}) {

    const state = readState(install);

    if (!state || state.status !== "restarting" || !state.plan) return null;

    if (!switched(install, state)) {
        writeState(install, { ...state, status: "failed", error: "the server restarted before the new version was put in place", finished_at: Date.now() });
        return null;
    }

    const boots = (state.boots || 0) + 1;

    writeState(install, { ...state, boots });

    if (state.mode === "spawn") return state;

    if (boots > LIMITS.boots) {
        if (rollBackNow(install, state, `the new version did not start (${LIMITS.boots} tries)`, log)) exit(RESTART_EXIT_CODE);
        return null;
    }

    /* a boot that hangs before it confirms is a failed start too */
    const timer = setTimeout(() => {
        const now = readState(install);
        if (now && now.id === state.id && now.status === "restarting" && rollBackNow(install, state, "the new version did not come up within 3 minutes", log)) {
            exit(RESTART_EXIT_CODE);
        }
    }, LIMITS.bootDeadlineMs);

    if (typeof timer.unref === "function") timer.unref();

    return state;
}


/* the stage and the dependencies of a failed version are not needed any more */
function cleanup(install) {

    const stage = path.join(dirOf(install), "stage");

    const link = path.join(stage, "node_modules");

    /* a link to the live dependencies goes first: removing the stage must not follow it */
    if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);

    /* not a registered worktree (any more): the folder goes below */
    if (fs.existsSync(stage)) gitQuiet(install, ["worktree", "remove", "--force", stage]);

    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
    fs.rmSync(path.join(dirOf(install), "node_modules.failed"), { recursive: true, force: true, maxRetries: 3 });
    gitQuiet(install, ["worktree", "prune"]);
}


/* cleanup that must not stop what called it: the error, or null */
function tryCleanup(install) {

    try {
        cleanup(install);
        return null;
    } catch (error) {
        return error;
    }
}


/* the new version has served for a while: the update is done */
function confirm(install, expectedId) {

    const state = readState(install);

    if (!state || state.status !== "restarting" || (expectedId !== undefined && state.id !== expectedId)) return null;

    if (!switched(install, state)) {
        return writeState(install, { ...state, status: "failed", error: "the server restarted before the new version was put in place", finished_at: Date.now() });
    }

    const done = writeState(install, { ...state, status: "done", applied_commit: state.plan?.to?.commit || null, finished_at: Date.now() });

    /* leftovers are removed again before the next update */
    tryCleanup(install);

    return done;
}


module.exports = {
    DIR,
    LIMITS,
    RESTART_EXIT_CODE,
    apply,
    bootGuard,
    checkout,
    cleanup,
    confirm,
    tryCleanup,
    dirOf,
    git,
    patchState,
    readState,
    rollback,
    writeState
};
