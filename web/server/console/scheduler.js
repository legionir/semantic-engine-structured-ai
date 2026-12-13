"use strict";

/*
|--------------------------------------------------------------------------
| Scheduler (roadmap P5-07)
|--------------------------------------------------------------------------
|
| Runs the scheduled jobs (agent/schedule/ScheduleStore) inside the
| console server, as turns of their project's conversation, so a run
| started at 02:00 is in the panel like any other: its messages, its
| approvals, its changes.
|
|   - every tick the jobs file is read again, so a job the agent or the
|     panel saved applies at once;
|   - a slot missed while the server was down is skipped, or run once
|     (missed: "run_once"), never once per missed slot;
|   - overlap guard: a job whose previous run is still going, or whose
|     project is busy with another run, is skipped and the skip recorded;
|   - the job's approval policy travels with the run (mode deny / auto /
|     prompt with a risk threshold), so nothing waits for a person who is
|     not there unless the job asked for that;
|   - each start and end is a "schedule:run" event; how a run ended (or
|     why it was skipped) is a line in the job's history, and a failure
|     is also an error in the log, so it is noticed.
*/

const core = require("../../../agent");

const TIMING = Object.freeze({ tickMs: 20000, graceMs: 90000 });


module.exports = function createScheduler(shared) {

    const { runtime, conversations, startTask } = shared;
    const Store = core.ScheduleStore;
    const running = new Map();
    let timer = null;
    let ticking = false;

    const logs = () => shared.logs || core.LogStore.logs;

    function emit(job, trigger, status, detail) {

        try {
            runtime.events.emit("schedule:run", {
                schedule_id: job.id,
                name: job.name,
                project_id: job.project_id,
                trigger,
                status,
                ...(detail ? { detail: String(detail).slice(0, 300) } : {})
            });
        } catch (error) {
            logs().warn("schedule", `a schedule event could not be sent: ${error && error.message}`);
        }
    }

    function record(job, trigger, status, detail) {

        try {
            Store.recordRun(job.id, { trigger, status, detail });
        } catch (error) {
            /* the job was deleted while it ran: the event below still tells the panel */
            logs().warn("schedule", `history of "${job.name}" not saved: ${error && error.message}`);
        }
        emit(job, trigger, status, detail);
    }

    function skip(job, trigger, reason) {

        record(job, trigger, "skipped", reason);
        logs().warn("schedule", `"${job.name}" skipped: ${reason}`, { schedule_id: job.id, project_id: job.project_id });

        return { started: false, reason };
    }

    /* starts one run of a job now; resolves once it has started (or was skipped) */
    function fire(job, trigger, { projectAccess = null } = {}) {

        if (running.has(job.id)) return skip(job, trigger, "the previous run is still going");
        if (conversations.busy(job.project_id)) return skip(job, trigger, "the project was busy with another run");

        running.set(job.id, { trigger, at: Date.now() });
        emit(job, trigger, "started");
        logs().info("schedule", `"${job.name}" started (${trigger})`, { schedule_id: job.id, project_id: job.project_id });

        const ended = (status, detail) => {
            running.delete(job.id);
            record(job, trigger, status, detail);
            const level = status === "failed" ? "error" : "info";
            logs()[level]("schedule", `"${job.name}" ${status}${detail ? `: ${detail}` : ""}`, { schedule_id: job.id, project_id: job.project_id });
        };

        startTask(job.task, {
            projectId: job.project_id,
            kind: "schedule",
            projectAccess,
            runFlags: { approvalPolicy: { ...job.approval } }
        }).then(() => {
            const conv = conversations.get(job.project_id);
            const status = conv && ["failed", "cancelled"].includes(conv.status) ? conv.status : "done";
            ended(status, conv && conv.error ? conv.error.message : null);
        }, error => ended("failed", error && error.message));

        return { started: true };
    }

    /* one pass over the jobs: what is due runs, what was missed is skipped or run once */
    function tick(now = Date.now()) {

        if (ticking) return;
        ticking = true;

        try {
            for (const job of Store.list()) {

                if (job.enabled === false) continue;

                const slot = Store.nextRun(job, Date.parse(job.cursor || job.created_at) || now);

                if (slot === null || slot > now) continue;

                Store.setCursor(job.id, now);

                const late = now - slot > TIMING.graceMs;

                if (late && job.missed !== "run_once") {
                    skip(job, "schedule", `missed at ${new Date(slot).toISOString()} while the server was down`);
                    continue;
                }

                fire(job, late ? "catch-up" : "schedule");
            }
        } catch (error) {
            logs().error("schedule", `the scheduler could not read its jobs: ${error && error.message}`);
        } finally {
            ticking = false;
        }
    }

    function start() {

        if (timer) return;
        timer = setInterval(() => tick(), TIMING.tickMs);
        if (typeof timer.unref === "function") timer.unref();
    }

    function stop() {

        clearInterval(timer);
        timer = null;
    }

    function view(job) {

        return Store.view(job, { running: running.has(job.id) });
    }

    start();

    return {
        scheduler: { tick, fire, view, start, stop, isRunning: id => running.has(id) }
    };
};
