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
const settings = require("../config");
const eventstore = require("../persistence/EventStoreRepository");
const runtimeEngine = require("../runtime/engine");
const RunSnapshots = require("../runtime/RunSnapshots");
const RunLock = require("../persistence/RunLock");
const DataRoot = require("../persistence/DataRoot");
const { logs } = require("../runtime/LogStore");
const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const { detectPlanOnly } = require("../runtime/PlanOnlyIntent");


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

        /* Resolved before the context is created so a bad project reference
           still fails fast and no half-built run is ever tracked. */
        const projectContext =
            resolveRunProjectContext(options);

        /* R34: a plain-language plan-only request starts in plan mode even
           when the composer toggle was not used. */
        const planIntent =
            options.plan_mode === true
                ? { detected: false, marker: null }
                : detectPlanOnly(options.task);

        if (planIntent.detected) {

            events.emit("run:plan_only_detected", {
                task: options.task || "",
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
                approvalPolicy: options.approval_policy || null
            });

        const projectId =
            projectContext && projectContext.projectId
                ? projectContext.projectId
                : null;

        runManager.enqueue(context);

        /* P1-07: a run over the server-wide limit waits; the console says so */
        if (projectId && typeof runScheduler.canStart === "function" && !runScheduler.canStart(runScheduler.keyOf(projectId))) {

            const snapshot = runScheduler.snapshot();

            events.emit("run:queued", {
                project_id: projectId,
                turn_id: options.turn_id || null,
                active: snapshot.total_inflight,
                active_projects: snapshot.active_projects,
                limit: settings.get("MAX_CONCURRENT_PROJECT_RUNS"),
                reason:
                    runScheduler.inflightCount(runScheduler.keyOf(projectId)) >= settings.get("MAX_RUNS_PER_PROJECT")
                        ? "project limit"
                        : "server-wide limit"
            });
        }

        try {

        return await runScheduler.schedule(projectId, () =>
            runManager.execute(context, async () => {

            /* P3-09: the working tree before and after the task, as hidden refs */
            const snapshotRoot =
                projectContext?.workspaceRoot || WORKSPACE_ROOT;

            const snapshotOptions =
                { events, log: logs, projectId };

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
                if (context.run_open) {

                    context.run_open = false;

                    events.emit("run:error", {
                        run_id: context.id,
                        message: error.message,
                        cancelled: isRunCancelled(),
                        code: error.name || "RUNTIME_ERROR"
                    });
                }

                /* callers that emit their own terminal event must not double it */
                if (context.started_at) {
                    error.runTerminalEmitted = true;
                }

                throw error;

            } finally {
                await RunSnapshots.captureQuietly(snapshotRoot, context.runId, "after", snapshotOptions);
                releaseLock();
            }

            /* Leaving the async scopes restores the correlation context:
               run-local state is restored by RunManager's async scope. */
        }), { runId: context.runId, ticket: options.scheduler_ticket });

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

            const result =
                await runAgent();

            /*
            | Background processes must not keep the runtime alive.
            */

            toolRuntime.shutdown();

            /* never rejects: a failed write is logged by the append queue (plan D6) */
            await eventstore.flush();

            /*
            | A final action that carries an error is a failed run,
            | even though the agent loop itself completed.
            */

            process.exit(
                result?.error
                    ? 1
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
