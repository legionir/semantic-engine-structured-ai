"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const createConversations = require("../../web/server/console/conversations");
const createTaskRunner = require("../../web/server/console/task-runner");
const createSessionLog = require("../../web/server/console/session-log");
const createQueue = require("../../web/server/console/project-queue");
const jobsFor = require("../../web/server/console/project-jobs");
const { classifyTurn } = require("../../web/server/console/turn-outcome");

const response = { response: { content: "fixture answer" } };

test("turn classification uses structured stop reasons and keeps plan mode distinct", () => {
    const cases = [
        [{ action: response }, "done"],
        [{ action: response, planMode: true }, "planned"],
        [{ action: { ...response, error: { code: "MODEL_ERROR" } } }, "failed"],
        [{ action: { ...response, stop_reason: "deadline" }, planMode: true }, "failed"],
        [{ error: { cancelledReason: "cost_cap", code: "RUN_CANCELLED" } }, "failed"],
        [{ error: { code: "RUN_CANCELLED" } }, "cancelled"],
        [{ action: response, stopRequested: true }, "cancelled"],
        [{ error: new Error("could not cancel a fixture timer") }, "failed"],
        [{ action: null }, "failed"]
    ];
    for (const [input, expected] of cases) assert.equal(classifyTurn(input), expected);
});

function fixture(t, failFinal) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-turns-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const events = [];
    const saved = new Map();
    const state = { history: [], events: [], cycles: 0, lastPlanSignature: null, turnCounter: 0, status: "idle" };
    const bus = new EventEmitter();
    const runtime = {
        settings: { get: key => ({ STRUCTURED_AI_DATA_HOME: root, SESSIONS_ENABLED: true, PROJECT_QUEUE_MAX: 4 })[key] },
        sessions: {
            emptySession: () => ({ messages: [], events: [], history: [], calls: [] }),
            defaultRoot: () => path.join(root, "foreground"),
            saveSession(session, dataRoot, { durable } = {}) {
                if (failFinal && durable !== false) throw new Error("fixture writer failure");
                saved.set(dataRoot, structuredClone(session));
            }
        },
        events: { bus, emit(type, event) { events.push({ type, ...event }); } },
        currentPlanSummary: () => ({ exists: false }),
        resolveRunProjectContext: ({ projectId }) => ({ dataRoot: path.join(root, projectId || "foreground") }),
        runAgent: async ({ onRunTracked, turn_id, projectId }) => {
            onRunTracked(projectId ? "project-run" : "console-run", "queued", { planMode: !failFinal });
            onRunTracked(projectId ? "project-run" : "console-run", "running");
            events.push({ type: "fixture:started", turn_id, projectId });
            return response;
        }
    };
    const shared = { approvalStore: { pendingKeys: () => [] }, calls: new Map(), runtime, state };
    Object.assign(shared, createConversations(shared));
    Object.assign(shared, createQueue(shared), createSessionLog(shared));
    shared.recordGitReport = async () => {};
    return { events, root, saved, state, shared, runner: createTaskRunner(shared) };
}

for (const failFinal of [false, true]) {
    test(`both console paths preserve identity and ${failFinal ? "surface failed final save" : "save plan-only result"}`, async t => {
        const { events, root, saved, shared, runner } = fixture(t, failFinal);
        const jobs = jobsFor(shared);
        const jobId = await jobs.create("project-a", "queued");
        const run = runner.startTask("project fixture", { projectId: "project-a", jobId });
        if (failFinal) shared.projectQueue.add("project-a", "keep queued");
        await run;
        await runner.startTask("console fixture");
        await jobs.flush();
        const status = failFinal ? "failed" : "planned";
        assert.equal(jobs.get("project-a", jobId).status, status);
        assert.equal(jobs.get("project-b", jobId), null);
        assert.equal(shared.conversations.get("project-a").status, status);
        assert.equal(shared.state.status, status);
        const stops = events.filter(event => event.type === "run:status");
        const starts = events.filter(event => event.type === "fixture:started");
        assert.equal(stops.length, 2);
        for (let i = 0; i < stops.length; i++) {
            assert.equal(stops[i].status, status);
            assert.equal(stops[i].turn_id, starts[i].turn_id);
            assert.equal(stops[i].run_id, i === 0 ? "project-run" : "console-run");
            assert.equal(stops[i].project_id, starts[i].projectId);
            assert.equal(stops[i].durability, failFinal ? "failed" : "saved");
            assert.equal(stops[i].model_status, failFinal ? "done" : "planned");
            const checkpoint = saved.get(path.join(root, i === 0 ? "project-a" : "foreground"));
            assert.equal(checkpoint.status, failFinal ? "running" : "planned");
            if (!failFinal) assert.deepEqual(checkpoint.final_turn, {
                status, durability: "saved", turn_id: stops[i].turn_id, run_id: stops[i].run_id,
                answer: "fixture answer", error: null, model_status: status, plan_mode: true
            });
        }
        assert.notEqual(stops[0].turn_id, stops[1].turn_id);
        if (failFinal) {
            assert.equal(jobs.get("project-a", jobId).error_code, "CONVERSATION_SAVE_FAILED");
            assert.equal(stops[0].error.code, "CONVERSATION_SAVE_FAILED");
            assert.equal(stops[0].error.retryable, false);
            assert.equal(stops[0].answer, "fixture answer");
            assert.equal(shared.projectQueue.view("project-a").paused, true);
            assert.equal(shared.projectQueue.view("project-a").items[0].text, "keep queued");
            const harness = require("../ui/harness");
            const browser = harness.createWindow();
            harness.installGlobals(browser);
            global.Modal = require("../../web/public/modal.js");
            const { outcomeOf } = await import("../../web/public/app/run-outcome.js");
            assert.equal(outcomeOf(status, stops[0].error).action, null);
        }
    });
}
