"use strict";

/*
|--------------------------------------------------------------------------
| Running the agent
|--------------------------------------------------------------------------
|
| runAgent (one run in the scheduler, with after-task hooks) and the CLI
| entry point main().
|
| Part of the runtime's composition root (agent/agent.js): the factory reads
| what it needs from `host`, which agent.js and the earlier factories have
| filled in, and returns what the rest of the runtime uses.
*/

const toolRuntime = require("../tools");
const events = require("../events");
const eventstore = require("../persistence/EventStoreRepository");
const runtimeEngine = require("../runtime/engine");
const RunSnapshots = require("../runtime/RunSnapshots");
const { restrict, requireTarget } = require("../runtime/RunProjectAccess");
const RunLock = require("../persistence/RunLock");
const DataRoot = require("../persistence/DataRoot");
const { logs } = require("../runtime/LogStore");
const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const { detectPlanOnly } = require("../runtime/PlanOnlyIntent");
const ProcessEnv = require("../config/ProcessEnvironment");
const WindDown = require("../runtime/WindDown");
const TerminalOutput = require("../cli/TerminalOutput");
const { withProjectConfiguration } = require("../projects/WorkspaceProfile");


module.exports = function createRunAgent(host) {

    const {
        applyAfterTaskHooks,
        cancelAllRuns,
        hookReportText,
        isRunCancelled,
        resolveRunProjectContext,
        runManager,
        runScheduler
    } = host;

    async function runAgentCore(...args) {

        return await runtimeEngine.runAgentCore(...args);

    }


    /*
    | Canonical run variant (EXECUTION_PLAN Phase 3):
    | the run gets its own AgentRunContext before anything starts, the whole
    | core executes inside the run's async scopes, and two such calls may
    | interleave without sharing messages, budgets or cancellation.
    |
    | The error path runs after-task hooks only when a run actually started;
    | failures during context resolution or registry validation do not inherit
    | them.
    */
    async function runAgentModular(options = {}) {

        const access = options.project_access;
        const requestedId = options.projectId ?? options.project?.projectId ?? options.project?.id ?? null;
        if (access && (requestedId || access.projectId)) requireTarget(access, requestedId);

        /* Resolved before the context is created so a bad project reference
           still fails fast and no half-built run is ever tracked. */
        const projectContext =
            resolveRunProjectContext(options);
        const projectAccess = access ? restrict(projectContext?.projectId) : null;
        if (access?.projectId) requireTarget(access, projectContext?.projectId);

        /* R34: a plain-language plan-only request starts in plan mode even
           when the composer toggle was not used. */
        /* the CLI runs without options: its task is AGENT_TASK, the same
           text the initial messages carry (capabilities.readTask) */
        const taskText =
            typeof options.task === "string"
                ? options.task
                : ProcessEnv.read("AGENT_TASK") || "";

        const planIntent =
            options.plan_mode === true
                ? { detected: false, marker: null }
                : detectPlanOnly(taskText);

        if (planIntent.detected) {

            events.emit("run:plan_only_detected", {
                task: taskText,
                marker: planIntent.marker
            });
        }

        const context =
            runManager.createRun({
                task: options.task || "",
                parentRunId: options.parent_run_id || null,
                project: projectContext,
                reasoningEffort: options.reasoning_effort || null,
                planMode: options.plan_mode === true || planIntent.detected,
                goal: options.goal || null,
                maxCostUsd: options.max_cost_usd ?? null,
                approvalPolicy: options.approval_policy || null,
                projectAccess
            });

        const projectId =
            projectContext && projectContext.projectId
                ? projectContext.projectId
                : null;

        runManager.enqueue(context);
        options.onRunTracked?.(context.runId, "queued", { planMode: context.planMode });

        try {

        return await runScheduler.schedule(projectId, () =>
            runManager.execute(context, () => withProjectConfiguration(projectContext, async () => {

            options.onRunTracked?.(context.runId, "running");

            /* P3-09: the working tree before and after the task, as hidden refs */
            const snapshotRoot =
                projectContext?.workspaceRoot || WORKSPACE_ROOT;

            const snapshotOptions =
                { events, log: logs, projectId };
            let afterSnapshotCaptured = false;

            /* plan D2: one process at a time on a project's data */
            const releaseLock = RunLock.acquire(
                DataRoot.fromProject(projectContext) || DataRoot.defaultDataRoot(),
                { owner: process.argv.includes("--serve") ? "server" : "cli" }
            );

            try {
            await RunSnapshots.captureQuietly(snapshotRoot, context.runId, "before", snapshotOptions);

                const action = await runAgentCore(options);

                /* a run that answered after a limit cut it short says which */
                if (context.cancelled_reason && action && typeof action === "object" && !action.stop_reason) {
                    action.stop_reason = context.cancelled_reason;
                }

                return action;

            } catch (error) {

                /* which limit stopped it, for the CLI exit code (P3-07) */
                if (context.cancelled_reason && !error.cancelledReason) {
                    error.cancelledReason = context.cancelled_reason;
                }

                if (
                    context.started_at &&
                    !context.after_hooks_ran
                ) {

                    try {

                        const finalized =
                            await applyAfterTaskHooks(null, error);

                        const report =
                            hookReportText(finalized.report);

                        if (report) {
                            error.message = `${error.message}\n\nAutomated routine:\n${report}`;
                        }

                    } catch (hookError) {

                        error.message =
                            `${error.message}\n\nafter_task hooks could not finish: ${hookError.message}`;
                    }
                }

                /*
                | Single terminal path (audit REL-013): a model / tool / cancel /
                | hook exception ends the run with run:error - the event
                | Observability, the journal and the event store count. Without
                | it the run stays "active" forever and the failure never reaches
                | metrics. A run that already emitted run:end is not ended twice.
                */

                let changedFiles = null;
                let snapshotsAvailable = false;

                if (context.started_at) {
                    try {
                        const afterSnapshot = await RunSnapshots.captureQuietly(
                            snapshotRoot,
                            context.runId,
                            "after",
                            snapshotOptions
                        );

                        if (afterSnapshot) {
                            afterSnapshotCaptured = true;
                            const diff = await RunSnapshots.diff(snapshotRoot, context.runId, { maxChars: 0 });
                            changedFiles = diff.files;
                            snapshotsAvailable = true;
                        }
                    } catch (snapshotError) {
                        logs.warn("runtime", `could not build the run's final file summary: ${snapshotError.message}`, { run_id: context.runId });
                    }
                }

                /* RT-15/R10 and RT-12: every stopped run gets a structural
                   summary, even when the stop was not a budget error. */
                if (WindDown.isBudgetError(error)) {

                    try {

                        const action = WindDown.windDownAction(error, host, { changedFiles, snapshotsAvailable });

                        events.emit("run:winddown", {
                            run_id: context.id,
                            reason: action.stop_reason,
                            answer_chars: action.response.content.length,
                            summary: action.response.content,
                            changed_files: action.changed_files ?? null
                        });

                        /* review #10: one terminal event per run, and a budget
                           stop is not a success: callers and parent runs read
                           ok:false with the stop reason and outcome "budget" */
                        if (context.run_open) {

                            context.run_open = false;

                            events.emit("run:end", {
                                run_id: context.id,
                                action,
                                ok: false,
                                outcome: "budget",
                                stop_reason: action.stop_reason,
                                wind_down: true
                            });
                        }

                        return action;

                    } catch (windDownError) {
                        events.emit("run:winddown_failed", {
                            run_id: context.id,
                            message: windDownError.message
                        });
                    }
                }

                const cancelled =
                    Boolean(
                        context.cancelled_reason ||
                        error.cancelledReason ||
                        error.code === "RUN_CANCELLED" ||
                        isRunCancelled()
                    );

                const failureSummary = WindDown.failureAction(error, host, {
                    changedFiles,
                    snapshotsAvailable,
                    cancelled
                });

                events.emit("run:winddown", {
                    run_id: context.id,
                    reason: failureSummary.stop_reason,
                    answer_chars: failureSummary.response.content.length,
                    summary: failureSummary.response.content,
                    changed_files: failureSummary.changed_files,
                    plan: failureSummary.plan,
                    last_error: failureSummary.last_error
                });

                error.message = `${error.message}\n\n${failureSummary.response.content}`;

                if (context.run_open) {

                    context.run_open = false;

                    events.emit("run:error", {
                        run_id: context.id,
                        message: error.message,
                        summary: failureSummary.response.content,
                        cancelled,
                        code: error.name || "RUNTIME_ERROR"
                    });
                }

                /* callers that emit their own terminal event must not double it */
                if (context.started_at) {
                    error.runTerminalEmitted = true;
                }

                throw error;

            } finally {
                context.stopBudgetTimer?.();
                if (!afterSnapshotCaptured) {
                    await RunSnapshots.captureQuietly(snapshotRoot, context.runId, "after", snapshotOptions);
                }
                releaseLock();
            }

            /* Leaving the async scopes restores the correlation context:
               run-local state is restored by RunManager's async scope. */
        })), {
            runId: context.runId,
            ticket: options.scheduler_ticket,

            /* P1-07/R37: the wait is announced by the scheduler itself, only
               when the run really queues, with the numbers that match */
            onQueued: info => events.emit("run:queued", {
                project_id: info.project_id,
                turn_id: options.turn_id || null,
                active: info.active_in_project,
                total_active: info.total_inflight,
                queue_depth: info.queue_depth,
                limit:
                    info.reason === "project limit"
                        ? info.per_project_limit
                        : info.workers_limit,
                reason: info.reason
            })
        });

        } catch (error) {

            /* rejected or cancelled before it ever started: settle its
               bookkeeping (queue entry, id) exactly once */
            if (context.status === "queued") {
                runManager.abandon(context, error);
            }

            throw error;
        }
    }


    async function runAgent(options = {}) {

        return await runAgentModular(options);

    }

    /*
    |--------------------------------------------------------------------------
    | Main
    |--------------------------------------------------------------------------
    */

    async function main() {

        /*
        | An interrupt cancels the in-flight request, the tool graph, and
        | every running sub-agent instead of leaving orphans behind.
        */

        for (const signalName of ["SIGINT", "SIGTERM"]) {

            process.on(
                signalName,
                () => {

                    console.error(
                        `\nReceived ${signalName}, cancelling run...`
                    );

                    cancelAllRuns(signalName.toLowerCase());

                    toolRuntime.shutdown();

                    setTimeout(
                        () => process.exit(130),
                        2000
                    ).unref();
                }
            );
        }

        try {

            const action =
                await runAgent();

            /*
            | Background processes must not keep the runtime alive.
            */

            toolRuntime.shutdown();

            /* never rejects: a failed write is logged by the append queue (plan D6) */
            await eventstore.flush();

            /*
            | A final action that carries an error is a failed run,
            | even though the agent loop itself completed. A wind-down
            | action is a budget stop (RT-15): the answer goes out and the
            | exit code says which limit ended the run, so a direct run
            | through this entry point is never silent.
            */

            /* review #19: the answer once on stdout, a one-line reason on
               stderr, and the exit only after stdout flushed */
            TerminalOutput.announceWindDown(action);

            TerminalOutput.writeThenExit(
                action?.response?.content && !action?.error
                    ? `\n${action.response.content}\n`
                    : "",
                action?.error
                    ? 1
                    : action?.wind_down
                        ? 4
                        : 0
            );

        } catch (error) {

            toolRuntime.shutdown();

            /* never rejects: a failed write is logged by the append queue (plan D6) */
            await eventstore.flush();

            console.error(
                "\nAgent failed:\n"
            );

            console.error(
                error
            );

            process.exit(1);
        }
    }


    return {
        main,
        runAgent
    };
};
