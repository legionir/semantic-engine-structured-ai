"use strict";

/*
|--------------------------------------------------------------------------
| Self-update (one click)
|--------------------------------------------------------------------------
|
| check()    asks the remote for the newest version (UpdateGit) every
|            UPDATE_CHECK_HOURS and on demand.
| apply()    one click, admin only:
|              fetching   the target again, and what would block it
|              installing the target in .update/stage, `npm ci` if needed
|              verifying  the staged console starts and answers (UpdateStage)
|              waiting    new tasks are refused; running ones (and their
|                         queued messages) finish, or are stopped when the
|                         operator asked; up to UPDATE_DRAIN_TIMEOUT_S
|              restarting the state file says what to switch, the server
|                         closes, and then (UpdateSwap)
|                           exit mode   the switch, then exit 75: systemd
|                                       or pm2 starts the new version
|                           spawn mode  a supervisor (the old code, copied)
|                                       switches, starts it and watches
|            Until restarting it can be cancelled; nothing live has changed.
| rollback() the same road back to the version before the last update.
| restart()  the same road without a switch (files changed on disk, or a
|            setting that needs a restart).
|
| The new version confirms itself 15 s after it listens; one that does not
| is rolled back (UpdateSwap.bootGuard, restart-supervisor.js).
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const BestEffort = require("../runtime/BestEffort");
const Handover = require("./UpdateHandover");
const ProcessEnvironment = require("../config/ProcessEnvironment");
const Swap = require("./UpdateSwap");
const UpdateGit = require("./UpdateGit");
const UpdateStage = require("./UpdateStage");

const TIMING = Object.freeze({ firstCheckMs: 60000 });
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const PHASES = Object.freeze(["fetching", "installing", "verifying", "waiting", "restarting"]);


function short(commit) {

    return commit ? String(commit).slice(0, 7) : null;
}


/* the last finished switch (a restart since then keeps it): what a rollback undoes */
function previousPlan(state) {

    if (!state || state.status !== "done") return null;

    return (state.kind === "restart" ? state.previous : state.plan) || null;
}


class UpdateManager {

    constructor({ install, settings, hooks = {}, logs = null, container = fs.existsSync("/.dockerenv") }) {

        this.install = install;
        this.container = container;
        this.settings = settings;
        this.hooks = hooks;
        this.logs = logs;
        this.info = null;
        this.job = null;
        this.attached = null;
        this.timer = null;
        this.supported = this.support();
        this.running = { version: null, commit: null, branch: null, describe: null };
        this.ready = this.supported.ok ? UpdateGit.current(install).then(value => (this.running = value)) : Promise.resolve();
        BestEffort.observed(this.ready);
        /* an update stopped before the restart (in memory: nothing on disk changed) */
        this.stopped = null;
        this.settle();
    }


    /* git checkout, not a container image */
    support() {

        if (this.container) {
            return { ok: false, reason: "This server runs in a container: update it by pulling the new image (docker compose pull && docker compose up -d)." };
        }

        if (!fs.existsSync(path.join(this.install, ".git"))) {
            return { ok: false, reason: `${this.install} is not a git checkout, so it cannot update itself: install it with git clone (README).` };
        }

        return { ok: true, reason: null };
    }


    /* the outcome of an update that ended in another process (a rollback, a failure), logged once */
    settle() {

        const state = Swap.readState(this.install);

        if (!state || state.status === "restarting" || state.seen) return;

        if (state.status !== "done") this.cleanup();

        Swap.patchState(this.install, { seen: true });
        this.log(state.status === "done" ? "info" : "error", `${state.kind || "update"} job ${state.id || "unknown"}: ${state.status}, approved=${state.selected_commit || "none"}, applied=${state.applied_commit || "none"}${state.error ? ` (${state.error})` : ""}`);
    }


    /* the last update: the one stopped here, or the one recorded on disk, whichever is newer */
    lastOutcome() {

        const state = Swap.readState(this.install);
        const recorded = state && state.status !== "restarting"
            ? { kind: state.kind || "update", status: state.status, error: state.error || null, from: state.plan?.from || null, to: state.plan?.to || null, id: state.id || null, selected_commit: state.selected_commit || null, applied_commit: state.applied_commit || null, finished_at: state.finished_at || null }
            : null;

        if (!this.stopped) return recorded;
        if (!recorded) return this.stopped;

        return (recorded.finished_at || 0) > this.stopped.finished_at ? recorded : this.stopped;
    }


    log(level, message) {

        const logs = this.logs?.();

        if (logs && typeof logs[level] === "function") logs[level]("update", message);
    }


    /* the stage of an update that ended; a failure is only logged (removed again next time) */
    cleanup() {

        const error = Swap.tryCleanup(this.install);

        if (error) this.log("warn", `leftovers of the last update were not removed: ${error.message}`);
    }


    setting(key, fallback) {

        const value = this.settings && typeof this.settings.get === "function" ? this.settings.get(key) : undefined;

        return value === undefined || value === null || value === "" ? fallback : value;
    }


    options() {

        return {
            channel: this.setting("UPDATE_CHANNEL", "branch") === "release" ? "release" : "branch",
            remote: String(this.setting("UPDATE_REMOTE", "origin")),
            branch: String(this.setting("UPDATE_BRANCH", "main"))
        };
    }


    /* exit: something restarts the process for us; spawn: the supervisor does */
    restartMode() {

        const chosen = this.setting("UPDATE_RESTART", "auto");

        if (chosen === "exit" || chosen === "spawn") return chosen;

        return ProcessEnvironment.read("INVOCATION_ID") || ProcessEnvironment.read("pm_id") !== undefined ? "exit" : "spawn";
    }


    /* ServeCommand hands over how to close and start this server */
    attach(handle) {

        this.attached = handle;
        this.start();

        /* this server is the new version: it confirms once it has served a while */
        const state = Swap.readState(this.install);

        if (state && state.status === "restarting") {
            const timer = setTimeout(() => {
                const done = Swap.confirm(this.install, state.id);
                if (done) {
                    Swap.patchState(this.install, { seen: true });
                    this.log(done.status === "done" ? "info" : "error", `${done.kind || "update"} job ${done.id}: ${done.status}, approved=${done.selected_commit || "none"}, applied=${done.applied_commit || "none"}${done.error ? ` (${done.error})` : ""}`);
                    this.emit();
                }
            }, Swap.LIMITS.confirmMs);
            if (typeof timer.unref === "function") timer.unref();
        }
    }


    start() {

        const hours = Number(this.setting("UPDATE_CHECK_HOURS", 12));

        clearTimeout(this.timer);
        this.timer = null;

        if (!this.supported.ok || !(hours > 0)) return;

        const next = delay => {
            this.timer = setTimeout(async () => {
                await BestEffort.settle(this.check());
                next(hours * 3600 * 1000);
            }, delay);
            if (typeof this.timer.unref === "function") this.timer.unref();
        };

        next(TIMING.firstCheckMs);
    }


    stop() {

        clearTimeout(this.timer);
        this.timer = null;
    }


    async check() {

        if (!this.supported.ok) return this.view();

        await this.ready;

        const options = this.options();
        const checkedAt = Date.now();
        let info;

        try {
            const remoteUrl = (await UpdateGit.git(this.install, ["remote", "get-url", options.remote])).stdout;
            const target = await UpdateGit.fetchTarget(this.install, options);
            const head = (await UpdateGit.git(this.install, ["rev-parse", "HEAD"])).stdout;

            info = { ...options, remote_url: remoteUrl, checked_at: checkedAt, error: null, head, latest: null, available: false, blockers: [], relation: "none" };

            if (target.commit) {
                const manifest = await UpdateGit.packageAt(this.install, target.commit);
                const relation = target.commit === head ? "same"
                    : await UpdateGit.isAncestor(this.install, head, target.commit) ? "behind"
                    : await UpdateGit.isAncestor(this.install, target.commit, head) ? "ahead" : "diverged";
                const between = relation === "behind" || relation === "diverged" ? await UpdateGit.commitsBetween(this.install, head, target.commit) : { total: 0, commits: [] };
                const modules = relation === "behind" ? await UpdateGit.dependenciesChanged(this.install, head, target.commit) : false;

                info.relation = relation;
                info.available = relation === "behind" || relation === "diverged";
                info.latest = { ref: target.ref, commit: target.commit, short: short(target.commit), version: manifest.version || null, ...between, dependencies_changed: modules };

                if (relation === "diverged") {
                    info.blockers.push({ code: "diverged", message: `This installation has commits that are not in ${target.ref}.`, hint: "Push or drop them (git log, git reset) before updating." });
                } else if (relation === "behind") {
                    info.blockers.push(...await UpdateGit.switchBlockers(this.install, { target: target.commit, needsModules: modules }));
                }
            }
        } catch (error) {
            info = { ...options, checked_at: checkedAt, error: error.message, latest: this.info?.latest || null, available: false, blockers: [] };
        }

        this.info = info;
        this.emit();

        return this.view(info);
    }


    /* what the panel shows (no secrets, no paths beyond the install folder) */
    view(info = this.info) {

        const options = info || this.options();
        const state = Swap.readState(this.install);
        const head = info?.head || this.running.commit;
        const switched = previousPlan(state);
        const previous = switched && head === switched.to.commit ? switched.from : null;

        return {
            supported: this.supported.ok,
            reason: this.supported.reason,
            install: this.install,
            channel: options.channel,
            branch: options.branch,
            remote: options.remote,
            remote_url: info?.remote_url || null,
            check_hours: Number(this.setting("UPDATE_CHECK_HOURS", 12)),
            restart_mode: this.restartMode(),
            can_restart: Boolean(this.attached),
            running: { ...this.running, short: short(this.running.commit) },
            files_changed: Boolean(head && this.running.commit && head !== this.running.commit),
            checked_at: info?.checked_at || null,
            check_error: info?.error || null,
            latest: info?.latest || null,
            relation: info?.relation || null,
            available: Boolean(info?.available),
            blockers: info?.blockers || [],
            warnings: this.warnings(),
            job: this.job ? { ...this.job, controller: undefined } : null,
            last: this.lastOutcome(),
            previous: previous ? { ...previous, short: short(previous.commit) } : null
        };
    }


    warnings() {

        const list = [];

        if (!this.setting("AGENT_CONSOLE_TOKEN", "") && this.restartMode() === "exit") {
            list.push("AGENT_CONSOLE_TOKEN is not set: after the restart the console has a new random token, printed in the service log.");
        }

        if (this.setting("AGENT_CONSOLE_PASSWORD_REQUIRED", false) === true) {
            list.push("Password sign-ins end with the restart: everyone signs in again.");
        }

        if (this.restartMode() === "exit") {
            list.push("systemd (or pm2) starts the new version: the unit needs Restart=always or Restart=on-failure.");
        }

        return list;
    }


    emit() {

        try {
            this.hooks.emit?.(this.view());
        } catch (error) {
            this.log("warn", `the update status was not sent: ${error.message}`);
        }
    }


    /* new runs are refused while the server waits to restart; queued messages still run */
    refuses(runOptions = {}) {

        return Boolean(this.job && (this.job.phase === "waiting" || this.job.phase === "restarting") && !runOptions.fromQueue);
    }


    phase(phase, message) {

        Object.assign(this.job, { phase, message, phase_at: Date.now() });
        this.log("info", `${this.job.kind}: ${phase}${message ? ` (${message})` : ""}`);
        this.emit();
    }


    cancel() {

        if (!this.job) return { cancelled: false, error: "no update is in progress" };
        if (this.job.phase === "restarting") return { cancelled: false, error: "the server is already restarting" };

        this.job.cancelled = true;
        this.job.controller.abort();
        this.emit();

        return { cancelled: true };
    }


    /* starts the pipeline; progress is in view().job and the update:status event */
    begin(kind, { stopRunning = false, expectedCommit } = {}) {

        if (!this.supported.ok) throw Object.assign(new Error(this.supported.reason), { status: 409 });
        if (!this.attached) throw Object.assign(new Error("only a console started with --serve can restart itself"), { status: 409 });
        if (this.job) throw Object.assign(new Error(`a ${this.job.kind} is already in progress`), { status: 409 });

        if (kind === "update" && (typeof expectedCommit !== "string" || !COMMIT_ID.test(expectedCommit))) {
            throw Object.assign(new Error("a full approved commit ID is required; check the update and confirm it again"), { status: 400 });
        }

        this.job = { id: crypto.randomBytes(6).toString("hex"), kind, phase: "fetching", message: null, started_at: Date.now(), selected_commit: kind === "update" ? expectedCommit : null, stop_running: Boolean(stopRunning), work: null, controller: new AbortController() };
        this.emit();

        const job = this.job;
        this.run().catch(error => {
            const cancelled = job.cancelled || error.cancelled;
            this.log(cancelled ? "info" : "error", `${kind} job ${job.id} stopped: approved=${job.selected_commit || "none"}, applied=none (${error.message})`);
            this.stopped = { id: job.id, kind, selected_commit: job.selected_commit, applied_commit: null, status: cancelled ? "cancelled" : "failed", error: cancelled ? "cancelled" : error.message, from: null, to: null, finished_at: Date.now() };
            this.cleanup();
            this.job = null;
            this.hooks.resume?.();
            this.emit();
        });

        return this.view();
    }


    async run() {

        const job = this.job;
        const plan = job.kind === "restart" ? null : await this.plan(job);

        if (plan) {
            this.phase("installing", plan.modules === "swap" ? "npm ci" : "dependencies unchanged");
            const stage = await UpdateStage.prepare(this.install, { commit: plan.to.commit, installModules: plan.modules === "swap", signal: job.controller.signal });
            this.phase("verifying", "starting the new version once");
            await UpdateStage.verify(stage, { signal: job.controller.signal });
        }

        await this.drain(job);
        await this.restart(job, plan);
    }


    /* where to go, checked again now: an update to the latest, or back to the previous */
    async plan(job) {

        const head = (await UpdateGit.git(this.install, ["rev-parse", "HEAD"])).stdout;
        const branch = (await UpdateGit.git(this.install, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true })).stdout || null;
        let to;
        let blockers;

        if (job.kind === "rollback") {
            const switched = previousPlan(Swap.readState(this.install));
            if (!switched || switched.to.commit !== head) throw new Error("there is no previous version to go back to");
            to = { ...switched.from, ref: short(switched.from.commit) };
        } else {
            const view = await this.check();
            if (view.check_error) throw new Error(view.check_error);
            if (view.latest?.commit !== job.selected_commit) {
                throw new Error("the update candidate changed; check for updates and confirm the new commit before installing");
            }
            if (!view.available) throw new Error("this server already runs the approved version, or the remote is behind it");
            to = { commit: job.selected_commit, branch: view.channel === "branch" ? view.branch : null, ref: view.latest.ref, version: view.latest.version };
            blockers = view.blockers;
            if (view.channel === "branch" && branch !== view.branch && (await UpdateGit.git(this.install, ["rev-parse", "--verify", "--quiet", `refs/heads/${view.branch}`], { allowFail: true })).ok &&
                !await UpdateGit.isAncestor(this.install, `refs/heads/${view.branch}`, to.commit)) {
                throw new Error(`the local branch ${view.branch} has commits that are not on the remote`);
            }
        }

        const modules = await UpdateGit.dependenciesChanged(this.install, head, to.commit);
        if (!blockers) blockers = await UpdateGit.switchBlockers(this.install, { target: to.commit, needsModules: modules });

        if (blockers.length > 0) throw new Error(blockers.map(item => item.message).join(" "));

        return { from: { commit: head, branch }, to, modules: modules ? "swap" : "keep" };
    }


    drain(job) {

        return Handover.drain(this, job);
    }


    restart(job, plan) {

        return Handover.restart(this, job, plan, previousPlan(Swap.readState(this.install)));
    }
}


module.exports = UpdateManager;
module.exports.PHASES = PHASES;
