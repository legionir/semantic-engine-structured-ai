"use strict";

/*
|--------------------------------------------------------------------------
| Project run routes
|--------------------------------------------------------------------------
|
| Starting, cancelling and inspecting runs of one project: tasks and chat,
| cancel, the active run, metrics, token usage and health.
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes, so the next group gets it.
*/

const { RunProjectAccess } = require("../../../agent");
const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");
const jobsFor = require("../console/project-jobs");
const { observe } = require("../console/admission-observation");


module.exports = async function ProjectRunsRoutes(shared, request, project) {

    const {
        conversations,
        projectQueue,
        projectSlotBusy,
        requestReasoningEffort,
        requestRunFlags,
        runtime,
        slotView,
        startTask,
        state
    } = shared;

    const {
        req,
        res,
        url
    } = request;

    const {
        projectId,
        requireAccess,
        requireRecord,
        suffix
    } = project;

    const projectAccess = RunProjectAccess.fromClaims(request.claims, projectId);
    const jobs = jobsFor(shared);
    const jobMatch = /^\/jobs\/([a-f0-9-]{36})$/.exec(suffix);
    if (suffix === "/jobs" && req.method === "GET") {
        requireAccess(projectId, "project:read");
        requireRecord(projectId);
        await jobs.flush();
        sendJson(res, 200, jobs.view(projectId));
        return true;
    }

    if (jobMatch && req.method === "GET") {
        requireAccess(projectId, "project:read");
        requireRecord(projectId);
        await jobs.flush();
        const job = jobs.get(projectId, jobMatch[1]);
        sendJson(res, job ? 200 : 404, job || { error: "Unknown job." });
        return true;
    }

    if (suffix === "/cancel" && req.method === "POST") {

        requireAccess(projectId, "project:write");
        requireRecord(projectId);

        const options = await readBody(req).catch(() => ({}));

        const cancelled = [];

        /* the turn that ends now must not start its next plan cycle */
        const conv = conversations.get(projectId);

        if (conv && conv.status === "running") {
            conv.stopRequested = true;
        }

        if (
            typeof runtime.runManager.activeRuns === "function"
        ) {

            /* a run still waiting for a slot is this turn too: Stop ends it before it starts */
            const waiting =
                typeof runtime.runManager.queuedRuns === "function"
                    ? runtime.runManager.queuedRuns()
                    : [];

            for (const run of [...runtime.runManager.activeRuns(), ...waiting]) {

                if (run.projectId === projectId && !cancelled.includes(run.runId)) {

                    runtime.cancelRunById(run.runId, "web console");
                    cancelled.push(run.runId);
                }
            }
        }

        if (state.projectId === projectId) {

            state.stopRequested = true;
            runtime.cancelRun("web console");
        }

        const dropped =
            runtime.runScheduler &&
            typeof runtime.runScheduler.cancelQueued === "function"
                ? runtime.runScheduler.cancelQueued(projectId, "web console")
                : 0;

        /* the message queue survives a cancel unless asked (P1-04) */
        const clearedQueue =
            options && options.clear_queue === true
                ? projectQueue.clear(projectId)
                : 0;

        sendJson(res, 200, {
            cancelled: true,
            project_id: projectId,
            run_ids: cancelled,
            queued_dropped: dropped,
            queue_cleared: clearedQueue
        });
        return true;
    }

    if (
        (suffix === "/tasks" || suffix === "/chat") &&
        req.method === "POST"
    ) {

        requireAccess(projectId, "project:write");

        const body = await readBody(req);

        const task =
            typeof body.task === "string"
                ? body.task.trim()
                : typeof body.message === "string"
                    ? body.message.trim()
                    : "";
        let reasoningEffort;
        let runFlags;
        try {
            reasoningEffort = requestReasoningEffort(body);
            runFlags = requestRunFlags(body);
        } catch (error) {
            sendJson(res, error.status || 400, { error: error.message });
            return true;
        }

        if (task === "") {

            sendJson(res, 400, {
                error: "task is required"
            });
            return true;
        }

        /*
        | Per-project gate: only THIS project's own run blocks it. The
        | message then waits in the project's queue for the next turn
        | (P1-04); `queue: false` (or PROJECT_QUEUE_MAX=0) keeps the
        | historical 409.
        */
        const record = requireRecord(projectId);
        const canQueue = body.queue !== false && projectQueue.enabled();
        const busyResponse = () => {
            sendJson(res, 409, {
                error: `project ${projectId} already has a run in progress`, project_id: projectId
            });
            observe(shared, "busy");
        };
        if (!canQueue && projectSlotBusy(projectId)) {
            busyResponse();
            return true;
        }

        const jobId = await jobs.create(projectId, "queued");
        if (shared.updater?.refuses?.({})) {
            await jobs.discard(jobId);
            sendJson(res, 503, { error: "the server is restarting for an update: try again in a minute", code: "UPDATING" });
            observe(shared, "updating");
            return true;
        }
        /* Re-evaluate after durability: another request may have started
           or the prior turn may have ended while this write was pending. */
        if (projectSlotBusy(projectId)) {
            if (!canQueue) {
                await jobs.discard(jobId);
                busyResponse();
                return true;
            }
            try {
                const item = projectQueue.add(projectId, task, { reasoningEffort, runFlags, projectAccess, jobId });
                sendJson(res, 202, {
                    accepted: true,
                    project_id: projectId,
                    queued: true,
                    job_id: jobId,
                    queued_message: item,
                    queue_length: projectQueue.view(projectId).items.length
                });
                observe(shared, "projectQueue");
            } catch (error) {
                await jobs.discard(jobId);
                sendJson(res, error.status || 400, {
                    error: error.message,
                    project_id: projectId,
                    ...(error.status === 429 ? { code: "PROJECT_QUEUE_FULL" } : {})
                });
                if (error.status === 429) observe(shared, "projectQueueFull");
            }
            return true;
        }

        const admission =
            runtime.runScheduler &&
            typeof runtime.runScheduler.admit === "function"
                ? runtime.runScheduler.admit(record.id)
                : { decision: "start", ticket: null };

        if (admission.decision === "reject") {
            await jobs.discard(jobId);

            sendJson(res, 429, {
                error: "run queue is full",
                code: "RUN_QUEUE_FULL",
                project_id: record.id
            });
            observe(shared, "schedulerFull");
            return true;
        }

        /* the ticket is the slot: schedule() consumes exactly this one, so
           the queued flag we answer with is the decision schedule() honors */
        startTask(task, {
            projectId: record.id,
            reasoningEffort,
            runFlags,
            jobId,
            schedulerTicket: admission.ticket,
            projectAccess
        }).catch(async error => {
            await jobs.update(jobId, "failed");
            runtime.runScheduler?.releaseAdmission?.(record.id, admission.ticket);
            shared.logs?.error("task", error?.message || "project task failed", {
                project_id: record.id,
                status: error?.status || 500
            });
        });

        sendJson(res, 202, {
            accepted: true,
            project_id: record.id,
            job_id: jobId,
            queued: admission.decision === "queue"
        });
        observe(shared, admission.decision === "queue" ? "schedulerQueue" : "start");
        return true;
    }

    if (suffix === "/run" && req.method === "GET") {

        requireAccess(projectId, "project:read");
        requireRecord(projectId);

        sendJson(res, 200, slotView(projectId));
        return true;
    }

    if (suffix === "/metrics" && req.method === "GET") {

        requireAccess(projectId, "project:read");
        requireRecord(projectId);

        const scheduler = runtime.runScheduler.snapshot();
        const onlyProject = counts => Object.hasOwn(counts, projectId) ? { [projectId]: counts[projectId] } : {};
        sendJson(res, 200, {
            project_id: projectId,
            metrics: runtime.observability.projectSnapshot(projectId),
            scheduler: {
                enabled: scheduler.enabled,
                inflight: onlyProject(scheduler.inflight),
                queues: onlyProject(scheduler.queues)
            }
        });
        return true;
    }

    /*
    | The project's token usage: one record per model request since
    | ?since= (ms, default a week ago), newest first, with totals by model,
    | agent, source and day. Tokens only, never a price.
    */
    if (suffix === "/usage" && req.method === "GET") {

        requireAccess(projectId, "project:read");
        const record = requireRecord(projectId);

        sendJson(res, 200, {
            project_id: record.id,
            retention_days: runtime.settings.get("USAGE_RETENTION_DAYS"),
            ...runtime.usage.read({
                roots: [runtime.projects.createProjectContext(record).dataRoot],
                ...runtime.usage.queryOptions(url && url.searchParams)
            })
        });
        return true;
    }

    if (suffix === "/health" && req.method === "GET") {

        requireAccess(projectId, "project:read");
        requireRecord(projectId);

        sendJson(res, 200, runtime.observability.healthOf(projectId));
        return true;
    }

    return false;
};
