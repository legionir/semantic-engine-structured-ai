"use strict";

const settings = require("../config");
const { SlotReservations } = require("./SlotReservations");


/*
|--------------------------------------------------------------------------
| Run Scheduler (EXECUTION_PLAN Phase 10 گام ۱)
|--------------------------------------------------------------------------
|
| Fair admission of project-scoped modular runs:
|
|   - distinct projects run in parallel up to MAX_CONCURRENT_PROJECT_RUNS
|   - one project is capped at MAX_RUNS_PER_PROJECT (default 1 = serialize)
|   - total inflight runs cap at MAX_WORKERS_PER_USER
|   - overflow goes on a per-project queue (round-robin dispatch)
|   - a full queue rejects immediately (RUN_QUEUE_FULL) instead of hanging
|
| Scheduler admission is active for project-scoped runs and unscoped
| callers continue through the same deterministic execution boundary.
|--------------------------------------------------------------------------
*/

function schedulerEnabled() {

    return true;
}


class RunScheduler {

    constructor() {

        this.inflight = new Map();
        this.queues = new Map();
        this.holds = new SlotReservations();
        this.rrCursor = 0;
        this.dispatching = false;
    }


    keyOf(projectId) {

        return projectId || null;
    }


    inflightCount(key) {

        return this.inflight.get(key) || 0;
    }


    queueOf(key) {

        if (!this.queues.has(key)) {
            this.queues.set(key, []);
        }

        return this.queues.get(key);
    }


    distinctActiveProjects() {

        const keys = new Set();

        for (const [key, n] of this.inflight) {

            if (key && n > 0) {
                keys.add(key);
            }
        }

        for (const key of this.holds.byKey.keys()) {

            if (key && this.holds.count(key, "start") > 0) {
                keys.add(key);
            }
        }

        return keys.size;
    }


    totalInflight() {

        let total = 0;

        for (const n of this.inflight.values()) {
            total += n;
        }

        return total + this.holds.totalCount("start");
    }


    memoryExceeded(key) {

        const memoryLimit = settings.get("PROJECT_MEMORY_LIMIT");

        return (
            memoryLimit > 0 &&
            typeof this.memoryFor === "function" &&
            this.memoryFor(key) >= memoryLimit
        );
    }


    canStart(key) {

        const perProject = settings.get("MAX_RUNS_PER_PROJECT");
        const concurrentProjects = settings.get("MAX_CONCURRENT_PROJECT_RUNS");
        const workers = settings.get("MAX_WORKERS_PER_USER");

        if (this.totalInflight() >= workers) {
            return false;
        }

        /* an admit("start") already holds a slot until its schedule() lands */
        const mine = this.inflightCount(key) + this.holds.count(key, "start");

        if (mine >= perProject) {
            return false;
        }

        if (mine === 0 && this.distinctActiveProjects() >= concurrentProjects) {
            return false;
        }

        if (this.memoryExceeded(key)) {
            return false;
        }

        return true;
    }


    /*
    | admit() reserves the slot it grants: the decision and the later
    | schedule() are one atomic step joined by the ticket, so a burst of
    | concurrent requests cannot all be told "start" and then all queue.
    */
    admit(projectId) {

        if (!schedulerEnabled() || !projectId) {
            return { decision: "start", ticket: null };
        }

        const key = this.keyOf(projectId);

        if (this.memoryExceeded(key)) {
            return { decision: "reject", ticket: null };
        }

        if (this.canStart(key)) {
            return { decision: "start", ticket: this.holds.hold(key, "start") };
        }

        /* the depth an answer must honour: jobs already queued plus queue
           decisions whose schedule() has not landed yet — otherwise a burst
           is all told "queued" and then rejected by schedule() */
        const depth =
            this.queueOf(key).length + this.holds.count(key, "queue");

        if (depth >= settings.get("RUN_QUEUE_LIMIT")) {
            return { decision: "reject", ticket: null };
        }

        return { decision: "queue", ticket: this.holds.hold(key, "queue") };
    }


    releaseAdmission(projectId, ticket) {
        return this.holds.consume(this.keyOf(projectId), ticket);
    }


    async schedule(projectId, fn, meta = {}) {

        if (!schedulerEnabled() || !projectId) {
            return fn();
        }

        const key = this.keyOf(projectId);

        if (this.memoryExceeded(key)) {

            const limit = settings.get("PROJECT_MEMORY_LIMIT");
            const error = new Error(
                `Project ${projectId} is over PROJECT_MEMORY_LIMIT (${limit})`
            );

            error.code = "PROJECT_MEMORY_LIMIT";
            error.status = 429;
            error.project_id = projectId;
            throw error;
        }

        /* the matching admit() ticket carries the decision it reported */
        const claim = this.holds.consume(key, meta.ticket);
        const forcedQueue = Boolean(claim && claim.kind === "queue");

        return new Promise((resolve, reject) => {

            const job = {
                fn,
                resolve,
                reject,
                projectId,
                runId: meta.runId || null,
                enqueuedAt: Date.now()
            };

            if (!forcedQueue && (claim || this.canStart(key))) {

                this.start(key, job);
                return;
            }

            const queue = this.queueOf(key);
            const limit = settings.get("RUN_QUEUE_LIMIT");

            /* a queue ticket already holds its depth; only an unticketed
               caller has to re-check the limit here */
            if (!claim && queue.length + this.holds.count(key, "queue") >= limit) {

                const error = new Error(
                    `Run queue for project ${projectId} is full ` +
                    `(RUN_QUEUE_LIMIT=${limit})`
                );

                error.code = "RUN_QUEUE_FULL";
                error.status = 429;
                error.project_id = projectId;
                reject(error);
                return;
            }

            queue.push(job);

            /* R37: the wait message is emitted here, where the run truly
               waits, with the counters that match the reason — never from
               the caller, where a slot may free before schedule() lands. */
            if (typeof meta.onQueued === "function") {

                const perProject = settings.get("MAX_RUNS_PER_PROJECT");

                meta.onQueued({
                    project_id: projectId,
                    run_id: job.runId,
                    reason:
                        this.inflightCount(key) >= perProject
                            ? "project limit"
                            : "server-wide limit",
                    active_in_project: this.inflightCount(key),
                    queue_depth: queue.length,
                    total_inflight: this.totalInflight(),
                    per_project_limit: perProject,
                    workers_limit: settings.get("MAX_WORKERS_PER_USER")
                });
            }

            /* a queue decision whose slot freed in the meantime still went
               through the queue — drain it now instead of stranding it */
            this.dispatch();
        });
    }


    start(key, job) {

        this.inflight.set(key, this.inflightCount(key) + 1);

        Promise.resolve()
            .then(() => job.fn())
            .then(job.resolve, job.reject)
            .finally(() => {

                const next = this.inflightCount(key) - 1;

                if (next <= 0) {
                    this.inflight.delete(key);
                } else {
                    this.inflight.set(key, next);
                }

                this.dispatch();
            });
    }


    dispatch() {

        if (this.dispatching) {
            return;
        }

        this.dispatching = true;

        try {

            for (;;) {

                const keys = [...this.queues.keys()].filter(
                    key => this.queueOf(key).length > 0
                );

                if (keys.length === 0) {
                    return;
                }

                let started = 0;

                for (let offset = 0; offset < keys.length; offset++) {

                    const index = (this.rrCursor + offset) % keys.length;
                    const key = keys[index];

                    if (!this.canStart(key)) {
                        continue;
                    }

                    const job = this.queueOf(key).shift();

                    if (!job) {
                        continue;
                    }

                    this.start(key, job);
                    this.rrCursor = (index + 1) % keys.length;
                    started++;
                    break;
                }

                if (started === 0) {
                    return;
                }
            }

        } finally {

            this.dispatching = false;
        }
    }


    /* Cancel ONE waiting run by its id: it is removed from its queue and its
       schedule() promise rejects with RUN_CANCELLED, so the caller settles it. */
    cancelQueuedRun(runId, reason) {

        if (!runId) {
            return false;
        }

        for (const [key, queue] of this.queues) {

            const index = queue.findIndex(job => job.runId === runId);

            if (index === -1) {
                continue;
            }

            const [job] = queue.splice(index, 1);

            const error = new Error(
                reason
                    ? `queued run ${runId} was cancelled (${reason})`
                    : `queued run ${runId} was cancelled`
            );

            error.code = "RUN_CANCELLED";
            error.status = 409;
            error.project_id = job.projectId;
            error.run_id = runId;

            if (queue.length === 0) {
                this.queues.delete(key);
            }

            job.reject(error);

            return true;
        }

        return false;
    }


    cancelQueued(projectId, reason) {

        const key = this.keyOf(projectId);

        if (!key || !this.queues.has(key)) {
            return 0;
        }

        const pending = this.queueOf(key).splice(0);

        for (const job of pending) {

            const error = new Error(
                reason || `queued run for project ${projectId} was cancelled`
            );

            error.code = "RUN_CANCELLED";
            error.status = 409;
            error.project_id = projectId;
            job.reject(error);
        }

        return pending.length;
    }


    snapshot() {

        const queues = {};

        for (const [key, list] of this.queues) {

            if (list.length > 0) {
                queues[key] = list.length;
            }
        }

        const inflight = {};

        for (const [key, n] of this.inflight) {

            if (n > 0) {
                inflight[key] = n;
            }
        }

        return {
            enabled: schedulerEnabled(),
            inflight,
            queues,
            total_inflight: this.totalInflight(),
            active_projects: this.distinctActiveProjects()
        };
    }


    reset() {

        for (const list of this.queues.values()) {

            for (const job of list) {

                const error = new Error("scheduler reset");
                error.code = "RUN_CANCELLED";
                job.reject(error);
            }
        }

        this.inflight.clear();
        this.queues.clear();
        this.holds.clear();
        this.rrCursor = 0;
        this.dispatching = false;
    }
}


const runScheduler = new RunScheduler();


module.exports = {
    RunScheduler,
    runScheduler,
    schedulerEnabled
};
