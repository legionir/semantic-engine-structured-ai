"use strict";

/*
|--------------------------------------------------------------------------
| Background turns (roadmap P1-03)
|--------------------------------------------------------------------------
|
| A project's turn that runs while the console's foreground is taken. It is
| a complete turn of that project's own conversation: the user message,
| the model's messages (routed here by live-events), the answer or error,
| a git report of the project's workspace, the end-of-turn approval sweep,
| a `run:status` the project's stream sees, then the next queued message
| or the next plan cycle. The foreground `state` is never touched.
*/


const core = require("../../../agent");
const startCheckpoint = require("./turn-checkpoint");
const { runFlagOptions } = require("./run-flags");
const { turnOutcome, persistenceError } = require("./turn-outcome");


const jobsFor = require("./project-jobs");

module.exports = function createBackgroundTurns(shared, support, scheduleNext) {

    const jobs = jobsFor(shared);
    const {
        conversations,
        projectQueue,
        recordGitReport,
        runtime,
        state
    } = shared;

    const {
        attribution,
        continuationTask,
        projectWorkspace,
        rememberPlan,
        shouldAutoContinue,
        sweepApprovals
    } = support;


    async function run(task, runOptions) {

        const projectId = runOptions.projectId;

        const conv = conversations.ensure(projectId);

        Object.assign(conv, {
            status: "running",
            task,
            answer: null,
            error: null,
            startedAt: Date.now(),
            finishedAt: null,
            background: true,
            stopRequested: false
        });

        if (conv.session) {
            if (runOptions.projectAccess && !conv.session.project_access) conv.history = [];
            conv.session.project_access ||= runOptions.projectAccess || null;
        }
        rememberPlan(conv, runOptions);

        /* one counter for every turn the console starts keeps ids unique */
        const turn_id =
            `turn-${Date.now()}-${(state.turnCounter = (state.turnCounter || 0) + 1)}`;

        conv.currentTurnId = turn_id;
        const outcome = turnOutcome(turn_id, runOptions.runFlags);

        const addMessage = entry => conversations.addMessage(conv, entry);

        addMessage({ role: "user", kind: runOptions.kind || "message", content: task, turn_id });

        /* P1-06: saved now and while it runs, so a restart can continue it */
        const stopCheckpoint =
            startCheckpoint(
                runtime,
                () => conversations.saveConversation(conv, { durable: false }),
                () => `${conv.history.length}:${conv.messages.length}:${conv.events.length}`
            );

        /* how the turn ended; the conversation shows it once it has unwound */
        let settled = "failed";

        try {

            const action =
                await runtime.runAgent({
                    task,
                    turn_id,
                    history: conv.history,
                    projectId,
                    onRunTracked(runId, status, metadata) {
                        outcome.track(runId, status, metadata);
                        jobs.update(runOptions.jobId, status, runId);
                    },
                    ...(runOptions.reasoningEffort ? { reasoning_effort: runOptions.reasoningEffort } : {}),
                    ...(runOptions.schedulerTicket ? { scheduler_ticket: runOptions.schedulerTicket } : {}),
                    project_access: conv.session?.project_access || runOptions.projectAccess,
                    ...runFlagOptions(runOptions.runFlags)
                });

            conv.answer = action.response ? action.response.content : null;
            conv.error = action.error || null;
            settled = outcome.classify({ action, stopRequested: conv.stopRequested });

            if (conv.answer) {
                addMessage({ role: "assistant", kind: "response", turn_id, content: conv.answer });
            }

            if (conv.error) {
                addMessage({
                    role: "assistant",
                    kind: "error",
                    turn_id,
                    content: `${conv.error.code}: ${conv.error.message}`
                });
            }

        } catch (error) {

            settled = outcome.classify({ error, stopRequested: conv.stopRequested });
            const cancelled = settled === "cancelled";

            conv.error = {
                code: cancelled ? "CANCELLED" : error.name || "RUNTIME_ERROR",
                message: error.message,
                retryable: false
            };

            if (!error.runTerminalEmitted) {

                runtime.events.emit("run:error", {
                    message: error.message,
                    cancelled,
                    ...outcome.fields(),
                    ...attribution(projectId)
                });
            }

            addMessage({ role: "assistant", kind: "error", turn_id, content: error.message });

        } finally {

            stopCheckpoint();

            conv.finishedAt = Date.now();

            try {

                await recordGitReport({
                    workspace: projectWorkspace(projectId),
                    projectId,
                    turnId: turn_id,
                    addMessage
                });

                if (runtime.eventstore && typeof runtime.eventstore.flush === "function") {
                    await runtime.eventstore.flush();
                }

            } catch (error) {
                /* a report that cannot be made must not keep the turn open */
                core.LogStore.logs.warn("console", `the git report of a background turn could not be made: ${error && error.message}`); /* plan D9 */
            }

            /* the project is free only now that its turn has unwound: a
               message sent meanwhile waited in the queue instead of
               starting a turn this one's ending would then trample */
            if (conv.stopRequested) settled = "cancelled";
            conv.status = settled;

            sweepApprovals(turn_id);

            let durability;
            try {
                durability = conversations.saveConversation(conv, { strict: true, outcome: outcome.status(conv, settled, "saved") });
            } catch (error) {
                durability = "failed";
                conv.status = "failed";
                conv.error = persistenceError;
                if (conv.session) {
                    conv.session.status = "failed";
                    conv.session.final_turn = outcome.status(conv, settled, durability);
                }
                jobs.update(runOptions.jobId, "failed", undefined, persistenceError.code);
                projectQueue.setPaused(projectId, true);
                core.LogStore.logs.warn("sessions", `could not finalize a project conversation: ${error.message}`);
            }

            const next = durability === "failed" ? null : projectQueue.takeNext(conv);
            const again = durability !== "failed" && !next && shouldAutoContinue(conv, runOptions);
            if (durability !== "failed") jobs.update(runOptions.jobId, again ? "queued" : settled);

            runtime.events.emit("run:status", {
                ...outcome.status(conv, settled, durability),
                background: true,
                ...attribution(projectId)
            });

            if (next) {

                scheduleNext(next.text, {
                    projectId,
                    jobId: next.jobId,
                    reasoningEffort: next.reasoningEffort,
                    runFlags: next.runFlags,
                    projectAccess: next.projectAccess,
                    kind: next.kind,
                    fromQueue: true
                });

            } else if (again) {

                scheduleNext(continuationTask(), { ...runOptions, schedulerTicket: null, kind: "message", fromQueue: false });
            }
        }
    }


    return {
        run
    };
};
