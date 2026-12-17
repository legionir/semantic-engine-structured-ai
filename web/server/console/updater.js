"use strict";

/*
|--------------------------------------------------------------------------
| Self-update in the console (agent/update/UpdateManager)
|--------------------------------------------------------------------------
|
| What the update needs from the server: what is still running (every
| conversation, the runs the run manager holds, a discussion), how to stop
| it, how to pause the scheduler, and the update:status event the panel
| redraws from. startTask asks updateRefuses() before a new run.
|
| Queues live in memory: the messages still waiting when the server
| restarts (a queue a Stop paused) are written to .update/queues.json and
| put back, paused, by the next server.
*/

const fs = require("fs");
const path = require("path");
const core = require("../../../agent");
const jobsFor = require("./project-jobs");

const INSTALL = path.resolve(__dirname, "..", "..", "..");


module.exports = function createUpdater(shared, { install = INSTALL } = {}) {

    const { runtime, state } = shared;

    /* running work and the queued messages that will still run */
    function work() {

        const conversations = shared.conversations.list();
        const runManager = runtime.runManager;
        const active = runManager && typeof runManager.activeRuns === "function" ? runManager.activeRuns().length : 0;
        const waiting = runManager && typeof runManager.queuedRuns === "function" ? runManager.queuedRuns().length : 0;
        const consoleQueue = Array.isArray(state.queue) && !state.queuePaused ? state.queue.length : 0;
        const discussion = state.discussion && state.discussion.status === "running" ? 1 : 0;

        return {
            running: Math.max(active + waiting, conversations.filter(item => item.status === "running").length),
            /* a discussion cannot be stopped: waited for, or cut by the restart when the operator chose to stop */
            discussions: discussion,
            queued: consoleQueue + conversations.reduce((sum, item) => sum + (item.queue_paused ? 0 : item.queue_length || 0), 0),
            paused: conversations.reduce((sum, item) => sum + (item.queue_paused ? item.queue_length || 0 : 0), 0) + (state.queuePaused && Array.isArray(state.queue) ? state.queue.length : 0),
            approvals: conversations.reduce((sum, item) => sum + (item.pending_approvals || 0), 0)
        };
    }

    function cancelAll(reason) {

        const runManager = runtime.runManager;
        const runs = runManager ? [...(runManager.activeRuns?.() || []), ...(runManager.queuedRuns?.() || [])] : [];

        for (const run of runs) {
            runtime.cancelRunById(run.runId, reason);
        }

        runtime.cancelRun(reason);

        for (const id of shared.approvalStore.pendingKeys()) {
            shared.resolveApproval?.(id, false);
        }
    }

    const queuesFile = path.join(core.UpdateSwap.dirOf(install), "queues.json");

    async function saveQueues() {

        await jobsFor(shared).flush();
        const saved = [];
        const take = (projectId, holder) => {
            if (holder && Array.isArray(holder.queue) && holder.queue.length > 0) {
                saved.push({ project_id: projectId, items: holder.queue.map(item => ({ text: item.text, reasoningEffort: item.reasoningEffort, runFlags: item.runFlags, jobId: item.jobId, projectAccess: item.projectAccess, kind: item.kind })) });
            }
        };

        take(null, state);

        for (const item of shared.conversations.list()) {
            if (item.project_id) take(item.project_id, shared.conversations.get(item.project_id));
        }

        if (saved.length > 0) core.AtomicFile.writeFile(queuesFile, JSON.stringify(saved), { mode: 0o600, syncDir: true });
    }

    function restoreQueues() {

        const jobs = jobsFor(shared);
        const restored = new Set();
        let saved;

        try {
            saved = JSON.parse(fs.readFileSync(queuesFile, "utf8"));
            fs.rmSync(queuesFile, { force: true });
        } catch {
            /* nothing was waiting */
            jobs.finishRecovery(restored);
            return;
        }

        for (const group of Array.isArray(saved) ? saved : []) {
            try {
                for (const item of group.items || []) {
                    const projectId = group.project_id || null;
                    const job = item.jobId ? jobs.get(projectId, item.jobId) : null;
                    if (item.jobId && (job?.status !== "queued" || restored.has(item.jobId))) continue;
                    shared.projectQueue.add(projectId, item.text, {
                        ...item,
                        projectAccess: Object.hasOwn(item, "projectAccess") ? item.projectAccess : core.RunProjectAccess.restrict(projectId)
                    });
                    if (job) restored.add(job.job_id);
                }
                shared.projectQueue.setPaused(group.project_id || null, true);
            } catch (error) {
                core.LogStore.logs.warn("update", `queued messages of ${group.project_id || "the console"} were not restored: ${error.message}`);
            }
        }
        jobs.finishRecovery(restored);
    }

    restoreQueues();

    const updater = new core.UpdateManager({
        install,
        settings: runtime.settings,
        logs: () => shared.logs || core.LogStore.logs,
        hooks: {
            work,
            cancelAll,
            /* schedules wait while the server drains (missed ones follow their own "missed" rule) */
            hold: () => shared.scheduler?.stop(),
            pause: saveQueues,
            resume: () => shared.scheduler?.start?.(),
            emit: view => runtime.events.emit("update:status", { update: publicView(view) })
        }
    });

    return {
        updater,
        updateRefuses: runOptions => updater.refuses(runOptions)
    };
};


/* what every browser may see of an update: whether there is one and how it goes */
function publicView(view) {

    return {
        available: view.available,
        latest: view.latest ? { ref: view.latest.ref, version: view.latest.version, short: view.latest.short } : null,
        running: { version: view.running.version, short: view.running.short },
        job: view.job ? { kind: view.job.kind, phase: view.job.phase, message: view.job.message, work: view.job.work } : null,
        last: view.last ? { kind: view.last.kind, status: view.last.status, error: view.last.error } : null
    };
}


module.exports.publicView = publicView;
