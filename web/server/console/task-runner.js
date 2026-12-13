"use strict";

/*
|--------------------------------------------------------------------------
| Task runner
|--------------------------------------------------------------------------
|
| Starting a task in the default workspace or in a project's conversation:
| the foreground turn (the console's `state`, the /api/state contract) and,
| when the foreground is taken, the project's background turn
| (background-turns.js). Each project keeps its own conversation
| (conversations.js) and message queue (project-queue.js).
|
| Part of the console server's closure (ServerImplementation): it reads what
| it needs from `shared`, which the earlier factories have filled in, and
| returns what the later ones and the request handler use.
|
*/

const jobsFor = require("./project-jobs");
const core = require("../../../agent");
const createTurnSupport = require("./turn-support");
const createBackgroundTurns = require("./background-turns");
const startCheckpoint = require("./turn-checkpoint");
const { runFlagOptions } = require("./run-flags");


module.exports = function createTaskRunner(shared) {

    const {
        addMessage,
        calls,
        conversations,
        projectQueue,
        recordGitReport,
        runtime,
        saveSession,
        state
    } = shared;

    const support = createTurnSupport(shared);
    const jobs = jobsFor(shared);

    const {
        attribution,
        continuationTask,
        inRunProject,
        projectWorkspace,
        rememberPlan,
        shouldAutoContinue,
        sweepApprovals
    } = support;

    /*
    | Per-project conversations (plan phase 7 / step 3, roadmap P1-03). The
    | console has ONE foreground conversation (`state`), but that must not
    | serialise the whole process: a run for project B may start while
    | project A's run is in progress. Rules:
    |   - a project with a run in progress takes no second run: the route
    |     queues the message for its next turn (P1-04) or answers 409;
    |   - a run for another project starts at once and, when the foreground
    |     is busy, runs in the BACKGROUND as a full turn of its own
    |     conversation (no clobbering of `state`); a conversation that
    |     lives in the background stays there until it is reset;
    |   - a run with no project keeps the historical single-run gate.
    */
    function projectSlotBusy(projectId) {

        return conversations.busy(projectId);
    }

    function slotView(projectId) {

        return conversations.view(projectId);
    }


    /* the next turn of a conversation starts once this one has unwound */
    function scheduleNext(task, runOptions) {

        setTimeout(
            () => startTask(task, runOptions).catch(error => {
                /* a queued message that found its conversation taken again
                   waits at the front of the queue instead of being lost */
                if (error?.status === 409 && runOptions?.fromQueue) {
                    try {
                        projectQueue.add(runOptions.projectId || null, task, {
                            jobId: runOptions.jobId,
                            reasoningEffort: runOptions.reasoningEffort,
                            runFlags: runOptions.runFlags,
                            projectAccess: runOptions.projectAccess,
                            kind: runOptions.kind,
                            front: true
                        });
                        return;
                    } catch {
                        /* the queue is off or full: reported below */
                    }
                }
                jobs.update(runOptions?.jobId, "failed");
                shared.logs?.error("task", error?.message || "scheduled next turn failed", {
                    project_id: runOptions?.projectId || null,
                    status: error?.status || 500
                });
            }),
            50
        );
    }


    const background =
        createBackgroundTurns(shared, support, scheduleNext);


    async function startTask(task, runOptions = {}) {

        const projectId = runOptions.projectId || null;

        /* the server restarts for an update once the running tasks finish (console/updater.js) */
        if (shared.updateRefuses?.(runOptions)) {
            throw Object.assign(new Error("the server is restarting for an update: try again in a minute"), { status: 503, code: "UPDATING" });
        }

        if (projectId) {

            if (projectSlotBusy(projectId)) {

                throw Object.assign(
                    new Error(`project ${projectId} already has a run in progress`),
                    { status: 409 }
                );
            }

            /*
            | A project's turn always runs in that project's own conversation.
            | It used to take the foreground (the default workspace's
            | conversation) whenever that was idle: the project's turn then
            | continued the default's history, kept the first project's
            | project_context, shared one session id with every project and
            | was saved in the default data root.
            */
            runOptions.prepareAdmission?.();
            return background.run(task, runOptions);

        }

        if (state.status === "running") {

            throw Object.assign(
                new Error("a task is already running"),
                { status: 409 }
            );
        }

        runOptions.prepareAdmission?.();
        state.status = "running";
        state.stopRequested = false;
        state.projectId = projectId;

        const conv =
            projectId ? conversations.ensure(projectId) : null;

        if (conv) {

            Object.assign(conv, {
                status: "running",
                task,
                answer: null,
                error: null,
                startedAt: Date.now(),
                finishedAt: null,
                background: false,
                stopRequested: false
            });
        }

        rememberPlan(state, runOptions);

        if (runOptions.projectAccess && !state.session.project_access) state.history = [];
        state.session.project_access ||= runOptions.projectAccess || null;
        state.task = task;
        state.answer = null;
        state.error = null;
        state.startedAt = Date.now();
        state.finishedAt = null;

        const turn_id =
            `turn-${Date.now()}-${(state.turnCounter = (state.turnCounter || 0) + 1)}`;

        state.currentTurnId = turn_id;

        if (conv) {
            conv.currentTurnId = turn_id;
        }

        addMessage({
            role: "user",
            kind: runOptions.kind || "message",
            content: task,
            turn_id
        });

        /* P1-06: saved now and while it runs, so a restart can continue it */
        state.session.project_id = projectId;
        state.session.task = task;
        if (projectId && typeof runtime.resolveRunProjectContext === "function") {
            try {
                const projectCtx = runtime.resolveRunProjectContext({ projectId });
                if (projectCtx?.workspaceRoot) state.session.workspace = projectCtx.workspaceRoot;
                if (projectCtx?.project?.name) state.session.project_name = projectCtx.project.name;
            } catch {
                /* project context optional */
            }
        }

        /*
        | How the turn ended. state.status stays "running" until the turn has
        | unwound (git report, event store flush): a client that sees "done"
        | can edit, rewind or send at once, and nothing of this turn lands
        | after its next message.
        */
        let verdict = "running";

        const stopCheckpoint =
            startCheckpoint(
                runtime,
                () => saveSession({ durable: false }),
                () => `${state.history.length}:${state.session.messages.length}:${calls.size}`
            );

        try {

            const action =
                await runtime.runAgent({
                    task,

                    turn_id,

                    history:
                        state.history,

                    ...(projectId
                        ? { projectId }
                        : {}),
                    ...(runOptions.reasoningEffort
                        ? { reasoning_effort: runOptions.reasoningEffort }
                        : {}),
                    project_access: state.session.project_access,
                    ...(runOptions.schedulerTicket ? { scheduler_ticket: runOptions.schedulerTicket } : {}),
                    ...runFlagOptions(runOptions.runFlags)
                });

            state.answer =
                action.response
                    ? action.response.content
                    : null;

            state.error =
                action.error || null;

            verdict =
                action.error
                    ? "failed"
                    : runOptions.runFlags && runOptions.runFlags.planMode
                        ? "planned"
                        : "done";

            if (state.answer) {

                addMessage({
                    role: "assistant",
                    kind: "response",
                    turn_id,
                    content: state.answer
                });
            }

            if (state.error) {

                addMessage({
                    role: "assistant",
                    kind: "error",
                    turn_id,
                    content:
                        `${state.error.code}: ${state.error.message}`
                });
            }

        } catch (error) {

            /* outside the run's async scope currentRun() is the idle legacy
               run, so the run's own verdict travels on the error */
            const cancelled =
                runtime.isRunCancelled() ||
                Boolean(error && error.cancelledReason) ||
                state.stopRequested === true ||
                Boolean(conv && conv.stopRequested);

            state.error = {
                code:
                    cancelled
                        ? "CANCELLED"
                        : error.name || "RUNTIME_ERROR",

                message:
                    error.message,

                retryable: false
            };

            verdict =
                cancelled
                    ? "cancelled"
                    : "failed";

            /* the runtime already ended a started run with run:error; only a
               failure before the run started still needs its terminal event */
            if (!error.runTerminalEmitted) {

                runtime.events.emit("run:error", {
                    message: error.message,
                    cancelled,
                    ...attribution(projectId)
                });
            }

            addMessage({
                role: "assistant",
                kind: "error",
                turn_id,
                content: error.message
            });

        } finally {

            stopCheckpoint();

            state.finishedAt = Date.now();

            /* how this turn ended, kept apart from the shared state a turn
               started while this one unwinds would overwrite */
            const settled = {
                status: verdict,
                answer: state.answer,
                error: state.error
            };

            if (conv) {

                Object.assign(conv, {
                    answer: state.answer,
                    error: state.error,
                    finishedAt: state.finishedAt,
                    /* a later background turn of this project continues here */
                    history: state.history.slice()
                });
            }

            /* Record what this run changed in git — shown in the
               conversation and streamed as a git:report event. */
            try {

                await recordGitReport(
                    projectId ? { workspace: projectWorkspace(projectId), turnId: turn_id } : {}
                );

                if (runtime.eventstore && typeof runtime.eventstore.flush === "function") {
                    await runtime.eventstore.flush();
                }

            } catch (error) {
                /* a report that cannot be made must not keep the turn open */
                core.LogStore.logs.warn("console", `the git report of a turn could not be made: ${error && error.message}`); /* plan D9 */
            }

            /* only now is the turn over for anyone looking */
            state.status = verdict;

            /* the project is free only now that its turn has unwound: a
               message sent meanwhile waited in the queue instead of
               starting a turn this one's ending would then trample */
            if (conv) {
                conv.status = settled.status;
            }

            /* a message queued for this project is the operator's next
               turn; it goes before the next plan cycle */
            let next =
                conv ? projectQueue.takeNext(conv) : null;

            /* the console's own conversation (no project) queues too */
            let nextProjectId = projectId;

            if (!next && !projectId) {
                next = projectQueue.takeNext(projectQueue.holderOf(null));
            }

            if (conv && state.stopRequested) {
                conv.stopRequested = true;
            }

            /*
            | The continuation is the SAME run for the same project: it
            | inherits the options (projectId, ...) of the run that just
            | ended. Without them the next cycle silently fell back to the
            | default project (audit F-002 / AUTO_CONTINUE drops project scope).
            */
            if (
                !next &&
                !(runOptions.runFlags && runOptions.runFlags.planMode) &&
                shouldAutoContinue(state, runOptions)
            ) {

                scheduleNext(continuationTask(), { ...runOptions, kind: "message", fromQueue: false });

            } else if (!next && projectId) {

                /* a message queued in the console view while this project
                   held the foreground runs once the foreground is free */
                next = projectQueue.takeNext(projectQueue.holderOf(null), { turnEnded: false });
                nextProjectId = null;
            }

            sweepApprovals(turn_id);

            runtime.events.emit("run:status", {
                status: state.status,
                answer: state.answer,
                error: state.error,
                turn_id,
                /* P3-03: the panel offers approve / revise for this plan */
                ...(runOptions.runFlags && runOptions.runFlags.planMode ? { plan_mode: true } : {}),
                ...attribution(projectId)
            });

            state.session.turns =
                state.session.messages.filter(
                    message => message.role === "user"
                ).length;

            saveSession();

            if (next) {

                scheduleNext(next.text, {
                    projectId: nextProjectId,
                    jobId: next.jobId,
                    reasoningEffort: next.reasoningEffort,
                    runFlags: next.runFlags,
                    projectAccess: next.projectAccess,
                    kind: next.kind,
                    fromQueue: true
                });
            }
        }
    }

    return {
        inRunProject,
        projectSlotBusy,
        slotView,
        startTask
    };
};
