"use strict";

/*
| Unit coverage for the RT batch of the ui-audit execution plan:
| WindDown (RT-15), PlanProgressSync (RT-18), JsonRepair (RT-4),
| the repetition guard (RT-4), ToolLoad (RT-11), the usage log's
| failed-request records (RT-10), the archive_search loop counter
| (RT-13) and the TOOL_PROTOCOL pin (RT-3).
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORKSPACE =
    fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-test-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME =
    fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-state-"));

const results = [];


async function test(name, fn) {

    try {

        await fn();

        results.push({ name, ok: true });

        console.log(`  ok   ${name}`);

    } catch (error) {

        results.push({ name, ok: false, error });

        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


async function main() {

    console.log("\nwind down (RT-15)");

    const WindDown = require("../../agent/runtime/WindDown");

    await test("budget errors are recognised", () => {

        assert.equal(WindDown.isBudgetError({ cancelledReason: "cost_cap" }), true);
        assert.equal(WindDown.isBudgetError({ code: "BUDGET_EXCEEDED" }), true);
        assert.equal(WindDown.isBudgetError({ cancelledReason: "user_stop" }), false);
        assert.equal(WindDown.isBudgetError(null), false);
    });

    await test("the wind-down final action keeps the stop reason and reports the plan", () => {

        const fakeHost = {
            settings: { get: () => 0 },
            currentPlanSummary: () => ({
                exists: true, done: 3, pending: 2, in_progress: 1,
                next_step: { title: "write the report" }
            }),
            currentRun: () => ({})
        };

        const action = WindDown.windDownAction(
            { cancelledReason: "cost_cap" },
            fakeHost,
            { snapshotsAvailable: true, changedFiles: [{ status: "M", path: "src/runtime.js" }, { status: "A", path: "test/runtime.test.js" }] }
        );

        assert.equal(action.action, "final");
        assert.equal(action.stop_reason, "cost_cap");
        assert.equal(action.wind_down, true);
        assert.equal(action.changed_files, 2);
        assert.match(action.response.content, /cost cap was reached/);
        assert.match(action.response.content, /3 step\(s\) done/);
        assert.match(action.response.content, /write the report/);
    });

    await test("cancelled and failed runs receive a structural summary with changed files and open plan steps", () => {

        const host = {
            currentRun: () => ({ id: "run-rt12" }),
            currentPlanView: () => ({
                exists: true,
                done: 2,
                pending: 2,
                in_progress: 1,
                next_step: { title: "finish the integration tests" },
                phases: [{
                    steps: [
                        { title: "finish the integration tests", status: "in_progress" },
                        { title: "write deployment notes", status: "pending" },
                        { title: "run smoke tests", status: "pending" }
                    ]
                }]
            })
        };

        const cancelled = WindDown.failureAction(
            Object.assign(new Error("request aborted by user"), { code: "RUN_CANCELLED" }),
            host,
            {
                cancelled: true,
                snapshotsAvailable: true,
                changedFiles: [
                    { status: "M", path: "src/runtime.js" },
                    { status: "A", path: "test/runtime.test.js" }
                ]
            }
        );

        assert.equal(cancelled.stop_reason, "cancelled");
        assert.match(cancelled.response.content, /2 step\(s\) done, 3 open/);
        assert.match(cancelled.response.content, /src\/runtime.js \(modified\)/);
        assert.match(cancelled.response.content, /test\/runtime.test.js \(added\)/);
        assert.match(cancelled.response.content, /finish the integration tests/);
        assert.match(cancelled.response.content, /Remaining steps: finish the integration tests; write deployment notes; run smoke tests/);
        assert.match(cancelled.response.content, /Last error: request aborted by user/);

        const failed = WindDown.failureAction(
            Object.assign(new Error("provider returned HTTP 503"), { code: "PROVIDER_UNAVAILABLE" }),
            host,
            { snapshotsAvailable: false, cancelled: false }
        );

        assert.equal(failed.stop_reason, "failed");
        assert.match(failed.response.content, /Changed files: unavailable/);
        assert.match(failed.response.content, /Last error: provider returned HTTP 503/);

    });


    await test("the wind-down answer keeps the budget sentence, never internal error text (review #10)", () => {

        const host = { settings: { get: () => 0 } };
        const budget = Object.assign(
            new Error("Run cancelled (token_cap): model request \u2014 the token budget of 500 (RUN_MAX_TOKENS) was reached: 600 tokens\n\nAutomated routine:\nhook lint failed at /srv/secret/path"),
            { code: "BUDGET_EXCEEDED", cancelledReason: "token_cap" }
        );
        const content = WindDown.windDownAction(budget, host).response.content;

        assert.match(content, /The token budget of 500 \(RUN_MAX_TOKENS\) was reached: 600 tokens\./);
        assert.doesNotMatch(content, /Run cancelled|Automated routine|\/srv\/secret/);

        const aborted = Object.assign(new Error("socket hang up at 10.0.0.7:8080"), { cancelledReason: "deadline" });
        const plain = WindDown.windDownAction(aborted, host).response.content;

        assert.doesNotMatch(plain, /socket hang up|10\.0\.0\.7/);
        assert.match(plain, /time budget ran out/);
    });

    console.log("\nterminal output (review #19)");

    const TerminalOutput = require("../../agent/cli/TerminalOutput");

    const fakeIo = () => {
        const io = { out: "", err: "", code: null, flushed: false };
        io.stdout = { write: (text, done) => { io.out += text; setImmediate(() => { io.flushed = true; done(); }); } };
        io.stderr = { write: text => { io.err += text; } };
        io.exit = code => { io.code = code; io.exitedAfterFlush = io.flushed; };
        return io;
    };

    await test("a wind-down prints its answer once and a one-line reason on stderr", async () => {

        const io = fakeIo();
        const action = { response: { content: "The run stopped because its cost cap was reached. Long answer." }, stop_reason: "cost_cap", wind_down: true };

        TerminalOutput.finish(action, { SUCCESS: 0, FAILED: 1, BUDGET: 4 }, {}, io);
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(io.out.split("Long answer.").length - 1, 1);
        assert.doesNotMatch(io.err, /Long answer/);
        assert.equal(io.err.trim().split("\n").length, 1);
        assert.match(io.err, /agent: .*cost cap was reached \(cost_cap\)/);
        assert.equal(io.code, 4);
    });

    await test("the process exits only after stdout flushed", async () => {

        const io = fakeIo();
        const previous = process.exitCode;

        TerminalOutput.writeThenExit("x".repeat(200000), 0, io);
        assert.equal(io.code, null, "no exit before the write callback");
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(io.code, 0);
        assert.equal(io.exitedAfterFlush, true);
        process.exitCode = previous;
    });

    console.log("\nplan progress sync (RT-18)");

    const Sync = require("../../agent/runtime/PlanProgressSync");

    const planOf = steps => ({ phases: [{ name: "p", steps }] });

    await test("a written path marks the one open step that names it", () => {

        const plan = planOf([
            { id: "s1", title: "Write Parser.js", status: "in_progress" },
            { id: "s2", title: "Write the report", status: "pending" }
        ]);

        const step = Sync.matchedStep(plan, ["src/Parser.js"]);

        assert.equal(step && step.id, "s1");
    });

    await test("two candidates for one path stay untouched", () => {

        const plan = planOf([
            { id: "s1", title: "Update index.js and app.js", status: "pending" },
            { id: "s2", title: "Rewrite index.js fully", status: "pending" }
        ]);

        assert.equal(Sync.matchedStep(plan, ["index.js"]), null);
    });

    await test("every written path must point at the step", () => {

        const plan = planOf([
            { id: "s1", title: "Write Parser.js", status: "pending" },
            { id: "s2", title: "Write the report", status: "pending" }
        ]);

        assert.equal(Sync.matchedStep(plan, ["src/Parser.js", "docs/report.md"]), null);
    });

    await test("written paths are collected from successful writes only", () => {

        const paths = Sync.writtenPaths(
            [
                { name: "fs_write", arguments: { path: "a.js" } },
                { name: "fs_write", arguments: { path: "b.js" } },
                { name: "fs_read", arguments: { path: "c.js" } }
            ],
            [
                { success: true },
                { success: false },
                { success: true }
            ]
        );

        assert.deepEqual(paths, ["a.js"]);
    });

    await test("fs_edit and apply_patch count as writes; fs_append does not exist (review #6)", () => {

        assert.deepEqual([...Sync.WRITE_TOOLS].sort(), ["apply_patch", "fs_edit", "fs_write"]);

        const paths = Sync.writtenPaths(
            [
                { id: "c1", name: "fs_edit", arguments: { path: "src/a.js" } },
                { id: "c2", name: "apply_patch", arguments: { patch: "*** Begin Patch" } },
                { id: "c3", name: "fs_append", arguments: { path: "x.log" } }
            ],
            [
                { id: "c1", name: "fs_edit", success: true, result: { path: "src/a.js" } },
                { id: "c2", name: "apply_patch", success: true, result: { files: [{ path: "src/b.js", operation: "modify" }, { path: "src/c.js", operation: "add" }] } },
                { id: "c3", name: "fs_append", success: true, result: { path: "x.log" } }
            ]
        );

        assert.deepEqual(paths, ["src/a.js", "src/b.js", "src/c.js"]);
    });

    await test("the direct-write warning has one path: RunState's notice, no second event (review #6)", () => {

        const emitted = [];
        const h = {
            events: { emit: (type, payload) => emitted.push(type) },
            logLine() {},
            currentPlanSummary: () => ({ exists: true, pending: 3, in_progress: 1 })
        };

        Sync.observeToolResults({
            h,
            scope: null,
            toolCalls: [{ id: "c1", name: "fs_write", arguments: { path: "unrelated-file.txt" } }],
            results: [{ id: "c1", name: "fs_write", success: true, result: { path: "unrelated-file.txt" } }],
            progress: {}
        });

        assert.equal(emitted.includes("run:main_direct_write"), false);
        assert.equal(require("../../agent/events/EventTypes").isKnownEventType("run:main_direct_write"), false);
    });

    await test("a file name only matches a step that names that file, not a substring (review #7)", () => {

        const plan = planOf([
            { id: "s1", title: "Write myindex.js helpers", status: "pending" },
            { id: "s2", title: "Write the report", status: "pending" }
        ]);

        assert.equal(Sync.matchedStep(plan, ["src/index.js"]), null);
        assert.deepEqual(Sync.namedFiles({ title: "Update index.js and src/app.js." }), ["index.js", "src/app.js"]);
    });

    await test("one file of a multi-file step moves it to in_progress, all of them to done (review #7)", () => {

        const step = { id: "s1", title: "Update index.js, app.js and routes.js", status: "pending" };

        assert.equal(Sync.nextStatus(step, new Set(["src/index.js"])), "in_progress");
        assert.equal(Sync.nextStatus(step, new Set(["src/index.js", "src/app.js"])), "in_progress");
        assert.equal(Sync.nextStatus(step, new Set(["src/index.js", "src/app.js", "web/routes.js"])), "done");
    });

    await test("the sync saves the plan only on a real transition and tracks the run's writes (review #7)", () => {

        const PlanRepository = require("../../agent/tools/planning/PlanRepository");

        PlanRepository.savePlan({
            ...require("../../agent/tools/planning/PlanModel").emptyPlan(),
            phases: [{ id: "p1", name: "p", steps: [
                { id: "s1", title: "Update index.js and app.js", status: "pending" },
                { id: "s2", title: "Write the docs", status: "pending" }
            ] }]
        });

        const emitted = [];
        const h = { events: { emit: (type, payload) => emitted.push({ type, ...payload }) }, logLine: (scope, line) => { if (/failed|skipped/.test(line)) throw new Error(line); } };
        const progress = {};
        const write = file => ({
            h, scope: null, progress,
            toolCalls: [{ id: file, name: "fs_write", arguments: { path: file } }],
            results: [{ id: file, name: "fs_write", success: true, result: { path: file } }]
        });

        const statusOf = () => PlanRepository.loadPlan().phases[0].steps[0].status;

        Sync.observeToolResults(write("src/index.js"));
        assert.equal(statusOf(), "in_progress");

        /* the same file again: no transition, no save, no event */
        const before = emitted.length;
        Sync.observeToolResults(write("src/index.js"));
        assert.equal(emitted.length, before);

        Sync.observeToolResults(write("src/app.js"));
        assert.equal(statusOf(), "done");
        assert.deepEqual(emitted.map(event => event.status), ["in_progress", "done"]);
        assert.deepEqual([...progress.writtenFiles].sort(), ["src/app.js", "src/index.js"]);
    });

    await test("a write from a sub-agent updates the plan step too (RT-18)", async () => {

        const PlanRepository = require("../../agent/tools/planning/PlanRepository");

        PlanRepository.savePlan({
            ...require("../../agent/tools/planning/PlanModel").emptyPlan(),
            phases: [{ id: "p1", name: "p", steps: [
                { id: "s1", title: "Write Parser.js", status: "pending" }
            ] }]
        });

        const engineContext = require("../../agent/runtime/engineContext");
        const execPath = require.resolve("../../agent/runtime/ToolGraphExecutor");
        const realExec = require(execPath);
        const previous = require.cache[execPath].exports;

        require.cache[execPath].exports = {
            ...realExec,
            executeToolGraph: async toolCalls =>
                toolCalls.map(call => ({ id: call.id, name: call.name, success: true, result: { path: call.arguments.path } })),
            appendToolConversation: () => {}
        };

        engineContext.bind({
            settings: { get: () => undefined },
            events: { emit() {} },
            logLine() {},
            currentPlanSummary: () => null,
            parseArguments: value => (typeof value === "string" ? JSON.parse(value) : value || {}),
            repairMarkdownPathArguments: (name, args) => ({ arguments: args, repaired_fields: [] })
        });

        try {
            const { process } = require("../../agent/runtime/ActionProcessor");
            const outcome = await process({
                kind: "sub",
                action: { action: "tool_call", tool_calls: [{ id: "c1", name: "fs_write", arguments: { path: "src/Parser.js", content: "x" } }] },
                message: {},
                messages: [],
                progress: {},
                agentName: "sub",
                scope: "sub_scope",
                depth: 1,
                allowedTools: ["fs_write"],
                iteration: 1
            });

            assert.equal(outcome.type, "continue");
            assert.equal(PlanRepository.loadPlan().phases[0].steps[0].status, "done", "the single named file was written");
        } finally {
            require.cache[execPath].exports = previous;
        }
    });

    await test("RT-13: writes no open step names earn a plan_update reminder and a plan:stale event", () => {

        const PlanRepository = require("../../agent/tools/planning/PlanRepository");

        PlanRepository.savePlan({
            ...require("../../agent/tools/planning/PlanModel").emptyPlan(),
            phases: [{ id: "p1", name: "p", steps: [
                { id: "s1", title: "Update index.js", status: "pending" },
                { id: "s2", title: "Write the docs", status: "pending" }
            ] }]
        });

        const emitted = [];
        const h = { events: { emit: (type, payload) => emitted.push({ type, ...payload }) }, logLine: (scope, line) => { if (/failed|skipped/.test(line)) throw new Error(line); } };
        const progress = {};
        const write = file => ({
            h, scope: null, progress,
            toolCalls: [{ id: file, name: "fs_write", arguments: { path: file } }],
            results: [{ id: file, name: "fs_write", success: true, result: { path: file } }]
        });

        /* a write a step names syncs it and never reminds */
        assert.equal(Sync.observeToolResults(write("src/index.js")), null);
        /* one stray file is not yet a stale plan */
        assert.equal(Sync.observeToolResults(write("lib/cache.js")), null);

        const reminder = Sync.observeToolResults(write("lib/store.js"));
        assert.ok(reminder, "the second stray file earns the reminder");
        assert.equal(reminder.role, "user");
        assert.equal(reminder.runtime, true);
        const notice = JSON.parse(reminder.content);
        assert.equal(notice.notice, "plan_stale");
        assert.deepEqual(notice.files, ["lib/cache.js", "lib/store.js"]);
        assert.deepEqual(notice.open_steps.map(step => step.id), ["s2"], "index.js closed s1");
        assert.match(notice.instruction, /plan_update/);
        assert.deepEqual(emitted.filter(event => event.type === "plan:stale").map(event => [event.files.length, event.open_steps]), [[2, 1]]);

        /* the count starts over, and a run gets two reminders at most */
        assert.equal(Sync.observeToolResults(write("lib/a1.js")), null);
        assert.ok(Sync.observeToolResults(write("lib/a2.js")));
        Sync.observeToolResults(write("lib/a3.js"));
        assert.equal(Sync.observeToolResults(write("lib/a4.js")), null);
        assert.equal(emitted.filter(event => event.type === "plan:stale").length, 2);
    });

    await test("delegation completion marks its assigned plan step done or blocked", () => {

        const PlanRepository = require("../../agent/tools/planning/PlanRepository");
        const PlanModel = require("../../agent/tools/planning/PlanModel");

        PlanRepository.savePlan({
            ...PlanModel.emptyPlan(),
            phases: [{
                id: "p1",
                name: "delegated work",
                steps: [
                    { id: "s1", title: "Implement parser", status: "pending", evidence: "" },
                    { id: "s2", title: "Add parser tests", status: "in_progress", evidence: "" },
                    { id: "s3", title: "Write docs", status: "pending", evidence: "" }
                ]
            }]
        });

        const emitted = [];
        const updates = Sync.syncDelegationResults(
            [
                { id: "d1", plan_step_id: "s1" },
                { id: "d2", plan_step_id: "s2" },
                { id: "d3" }
            ],
            [
                { id: "d1", success: true, result: { findings: ["Parser implemented"] } },
                { id: "d2", success: false, error: { code: "PROVIDER_UNAVAILABLE" } },
                { id: "d3", success: true, result: {} }
            ],
            { emit: (type, payload) => emitted.push({ type, ...payload }) },
            () => {}
        );

        const steps = PlanRepository.loadPlan().phases[0].steps;

        assert.deepEqual(updates.map(item => [item.step, item.status]), [
            ["s1", "done"],
            ["s2", "blocked"]
        ]);
        assert.deepEqual(steps.map(step => step.status), ["done", "blocked", "pending"]);
        assert.match(steps[0].evidence, /Delegation d1 completed successfully/);
        assert.match(steps[1].evidence, /PROVIDER_UNAVAILABLE/);
        assert.deepEqual(emitted.map(event => [event.step, event.status, event.source]), [
            ["s1", "done", "delegation"],
            ["s2", "blocked", "delegation"]
        ]);

    });


    console.log("\nconversation list plan progress (review #16)");

    await test("the list reads a plan once and again only after the file changed; failures are logged", () => {

        const { planProgress, clearPlanProgressCache } = require("../../web/server/console/plan-progress");
        const PlanRepository = require("../../agent/tools/planning/PlanRepository");
        const PlanModel = require("../../agent/tools/planning/PlanModel");
        const { logs } = require("../../agent/runtime/LogStore");

        clearPlanProgressCache();

        let views = 0;
        const runtime = {
            runWithProject: (context, fn) => fn(),
            resolveRunProjectContext: () => ({}),
            currentPlanView: () => {
                views++;
                const plan = PlanRepository.loadPlan();
                const steps = PlanModel.allSteps(plan);
                return { exists: true, steps: steps.length, done: steps.filter(step => step.status === "done").length, in_progress: 0, complete: false };
            }
        };

        PlanRepository.savePlan({
            ...PlanModel.emptyPlan(),
            phases: [{ id: "p1", name: "p", steps: [{ id: "s1", title: "One", status: "done" }, { id: "s2", title: "Two", status: "pending" }] }]
        });

        assert.deepEqual(planProgress(runtime, "prj-x"), { done: 1, total: 2, in_progress: 0, complete: false });
        assert.deepEqual(planProgress(runtime, "prj-x"), { done: 1, total: 2, in_progress: 0, complete: false });
        assert.equal(views, 1, "an unchanged plan file is not read again");

        const plan = PlanRepository.loadPlan();
        plan.phases[0].steps[1].status = "done";
        PlanRepository.savePlan(plan);

        assert.equal(planProgress(runtime, "prj-x").done, 2);
        assert.equal(views, 2, "a changed plan file is read again");

        const failing = { ...runtime, resolveRunProjectContext: () => { throw new Error("no such project prj-gone"); } };
        const recorded = [];
        const original = logs.debug;
        logs.debug = (source, message) => { recorded.push(message); };
        try {
            assert.equal(planProgress(failing, "prj-gone"), null);
        } finally {
            logs.debug = original;
        }
        assert.ok(recorded.some(message => /no such project prj-gone/.test(message)), "the failure is logged at debug level");
    });

    console.log("\njson repair and the repetition guard (RT-4)");

    const { removeDuplicateKeys } = require("../../agent/actions/JsonRepair");

    await test("duplicate keys inside one object are cut to the first value", () => {

        const repaired =
            removeDuplicateKeys('{"action":"tool_call","title":"a","title":"b","title":"c"}');

        assert.deepEqual(JSON.parse(repaired), { action: "tool_call", title: "a" });
    });

    await test("sibling objects keep one key each", () => {

        const text = '{"steps":[{"title":"one"},{"title":"two"}]}';

        /* null: nothing had to be repaired */
        assert.equal(removeDuplicateKeys(text), null);
    });

    await test("tool arguments with duplicate keys keep the first value even when they parse (review #17)", () => {

        const { parseToolArguments } = require("../../agent/actions/ActionParser");

        /* parses cleanly, where JSON.parse alone would keep "b.js" */
        const parsed = parseToolArguments('{"path":"a.js","content":"x","path":"b.js"}');
        assert.deepEqual(parsed.arguments, { path: "a.js", content: "x" });
        assert.equal(parsed.repaired, true);

        /* the salvage pass applies the same rule */
        const salvaged = parseToolArguments('note {"path":"a.js","path":"b.js"} trailing');
        assert.deepEqual(salvaged.arguments, { path: "a.js" });

        /* clean arguments are untouched and not reported as repaired */
        assert.deepEqual(parseToolArguments('{"path":"a.js"}'), { arguments: { path: "a.js" }, repaired: false });
    });

    const RepetitionGuardModule = require("../../agent/providers/RepetitionGuard");

    await test("a repeated JSON key trips the guard", () => {

        const text = `{"action":"tool_call","title":"a"${',"title":"a"'.repeat(30)}}`;

        assert.equal(
            typeof RepetitionGuardModule.describeLoop(text),
            "string"
        );
    });

    const planText = steps => JSON.stringify({
        action: "tool_call",
        tool_calls: [{ name: "plan_update", arguments: { steps: Array.from({ length: steps }, (_, i) => ({
            id: `s${i + 1}`, title: `Step ${i + 1}: implement part ${i + 1}`, status: "pending", agent: "implementation"
        })) } }]
    });

    const streamThrough = text => {
        const guard = new RepetitionGuardModule.RepetitionGuard();
        for (let i = 0; i < text.length; i += 37) {
            const found = guard.push(text.slice(i, i + 37));
            if (found) return found;
        }
        return null;
    };

    await test("a healthy 40-step plan_update streams through the guard", () => {
        assert.equal(streamThrough(planText(40)), null);
        assert.equal(streamThrough(planText(25)), null);
        assert.equal(streamThrough(planText(120)), null, "longer than the window, cut mid-string");
    });

    await test("the degenerate ','title' x126 sample still trips the guard", () => {
        const degenerate = '{"action":"tool_call","steps":["a' + '","title'.repeat(126) + '"';
        assert.equal(typeof streamThrough(degenerate), "string");
        assert.equal(typeof RepetitionGuardModule.describeLoop('{"a":1' + ',"title"'.repeat(126)), "string");
    });

    await test("the real run-2 title x126 envelope repairs to valid output with no lost fields", () => {

        const { removeDuplicateKeys } = require("../../agent/actions/JsonRepair");

        /* luna run 2: the same key 126 times in one object, around a real call */
        const broken =
            '{"action":"tool_call","tool_calls":[{"id":"c1","name":"fs_write","arguments":{"path":"a.js","content":"x"},"depends_on":[]}],"title":"a"'
            + ',"title":"a"'.repeat(125) + '}';

        const repaired = removeDuplicateKeys(broken);
        assert.ok(repaired, "the degenerate envelope is repaired, not dropped");
        const parsed = JSON.parse(repaired);
        assert.equal(parsed.action, "tool_call");
        assert.equal(parsed.tool_calls.length, 1);
        assert.equal(parsed.tool_calls[0].id, "c1");
        assert.deepEqual(parsed.tool_calls[0].depends_on, []);
        assert.equal(parsed.title, "a", "the first value wins");

        /* the guard trips on the raw stream, so the run spends at most one retry */
        assert.equal(typeof RepetitionGuardModule.describeLoop(broken), "string");
        assert.equal(typeof streamThrough(broken), "string");
    });

    console.log("\ntool load (RT-11)");

    const { selectToolLoad } = require("../../agent/prompt/ToolLoad");

    const declarations = ["schedule_create", "fs_read", "dashboard_widgets"].map(
        name => ({ function: { name } })
    );

    await test("lean defers the dashboard and scheduling groups", () => {

        const load = selectToolLoad(declarations, { mode: "lean" });

        assert.deepEqual(
            load.declarations.map(declaration => declaration.function.name),
            ["fs_read"]
        );
        assert.deepEqual(
            load.deferred.sort(),
            ["dashboard_widgets", "schedule_create"]
        );
    });

    await test("a tool the conversation already used stays declared", () => {

        const load = selectToolLoad(declarations, {
            mode: "lean",
            history: [
                { role: "assistant", tool_calls: [{ function: { name: "dashboard_widgets" } }] }
            ]
        });

        assert.deepEqual(
            load.declarations.map(declaration => declaration.function.name).sort(),
            ["dashboard_widgets", "fs_read"]
        );
    });

    await test("full keeps everything", () => {

        const load = selectToolLoad(declarations, { mode: "full" });

        assert.equal(load.declarations.length, 3);
        assert.equal(load.deferred.length, 0);
    });

    console.log("\nusage log (RT-10)");

    const Usage = require("../../agent/persistence/UsageRepository");

    await test("a request that never answered is kept as a failed record", () => {

        const record = Usage.recordOf({
            type: "request:end",
            run_id: "run-1",
            outcome: "error",
            duration_ms: 40
        });

        assert.equal(record.failed, true);
        assert.equal(record.outcome, "error");
        assert.equal(record.prompt_tokens, 0);
    });

    await test("an answered request without usage is counted as an estimated zero-token row (review #20)", () => {

        const record = Usage.recordOf({ type: "request:end", outcome: "answered", provider: "local", duration_ms: 12 });

        assert.equal(record.failed, undefined);
        assert.equal(record.estimated, true);
        assert.equal(record.no_usage, true);
        assert.equal(record.prompt_tokens, 0);
        assert.equal(record.completion_tokens, 0);
        assert.equal(record.provider, "local");

        /* an event with no outcome at all is not a request record */
        assert.equal(Usage.recordOf({ type: "request:end" }), null);
    });

    await test("read filters by run id", async () => {

        const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-usage-"));

        const day = new Date().toISOString().slice(0, 10);

        fs.mkdirSync(path.join(root, "usage"), { recursive: true });

        fs.writeFileSync(
            path.join(root, "usage", `${day}.jsonl`),
            `${JSON.stringify({ at: Date.now(), run_id: "run-1", prompt_tokens: 10, completion_tokens: 0, cached_tokens: 0, estimated: false })}\n` +
            `${JSON.stringify({ at: Date.now(), run_id: "run-2", prompt_tokens: 20, completion_tokens: 0, cached_tokens: 0, estimated: false })}\n`
        );

        const result = Usage.read({ roots: [root], runId: "run-1" });

        assert.equal(result.records.length, 1);
        assert.equal(result.records[0].run_id, "run-1");
    });

    console.log("\narchive_search loop counter (RT-13)");

    const tools = require("../../agent/tools");
    const { ARCHIVE_SEARCH_LIMIT } = require("../../agent/tools/memory/ArchiveTools");

    await test("past the limit the tool tells the model to stop searching", async () => {

        let last = null;

        for (let index = 0; index <= ARCHIVE_SEARCH_LIMIT + 1; index++) {

            last = await tools.executeTool(
                "archive_search",
                { query: "nothing to find", limit: 1 },
                { runId: "rt-loop-run" }
            );
        }

        assert.match(last.note, /per-run archive_search limit/);
        assert.match(last.note, /Do not search again/);

        const fresh = await tools.executeTool(
            "archive_search",
            { query: "nothing to find", limit: 1 },
            { runId: "rt-other-run" }
        );

        assert.match(fresh.note, /archive_get/);
    });

    console.log("\ntool protocol pin (RT-3)");

    const settings = require("../../agent/config");

    await test("envelope mode drops the native tools channel from the request", () => {

        const RequestBuilder = require("../../agent/prompt/RequestBuilder");
        const builder = new RequestBuilder({
            endpointFor: () => ({ model: "m", temperature: 0.2 }),
            RESPONSE_FORMAT_OF: () => ({ type: "json_schema" })
        });

        settings.set("TOOL_PROTOCOL", "envelope");

        const request = builder.build({
            messages: [{ role: "user", content: "hi" }],
            responseFormat: {},
            role: "MAIN"
        });

        settings.set("TOOL_PROTOCOL", "both");

        assert.equal(request.tools, undefined);
        assert.equal(request.parallel_tool_calls, undefined);
        assert.ok(request.messages.length === 1);
    });

    console.log("\nwind-down exit code (RT-15, direct entry point)");

    const { spawn } = require("child_process");
    const http = require("http");
    const REPO = path.join(__dirname, "..", "..");

    await test("a direct run that hits its deadline answers and exits with the budget code", async () => {

        const server = http.createServer((req, res) => {

            let body = "";

            req.on("data", chunk => body += chunk);

            req.on("end", () => {

                setTimeout(() => {

                    res.setHeader("content-type", "application/json");
                    res.end(JSON.stringify({
                        choices: [{ message: { role: "assistant", content: JSON.stringify({
                            version: "1.0", action: "final",
                            response: { type: "text", content: "too late" }, error: null
                        }) } }]
                    }));
                }, 5000);
            });
        });

        const port =
            await new Promise(resolve =>
                server.listen(0, "127.0.0.1", () => resolve(server.address().port))
            );

        try {

            const child = spawn(process.execPath,
                [path.join(REPO, "agent", "agent.js"), "go"],
                {
                    cwd: REPO,
                    env: {
                        ...process.env,
                        WORKSPACE_ROOT: fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-wd-")),
                        STRUCTURED_AI_DATA_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-wd-home-")),
                        AGENT_BASE_URL: `http://127.0.0.1:${port}/v1`,
                        ENDPOINT_MAIN_MODEL: "test-model",
                        AGENT_VERBOSE: "1",
                        AGENT_APPROVAL: "auto",
                        PROCESS_SANDBOX_MODE: "test",
                        MAX_RUN_MS: "1200",
                        RUN_WRAPUP_MS: "0",
                        MAX_REQUEST_MS: "60000",
                        MAX_REQUEST_RETRIES: "0"
                    }
                }
            );

            let stdout = "";
            let stderr = "";

            child.stdout.on("data", chunk => stdout += chunk);
            child.stderr.on("data", chunk => stderr += chunk);

            const code =
                await new Promise(resolve => child.on("close", resolve));

            assert.equal(code, 4);
            assert.match(stdout, /time budget ran out/);
            assert.match(stderr, /agent: .*time budget ran out/);

        } finally {

            server.close();
        }
    });

    console.log(`\n${results.filter(result => result.ok).length}/${results.length} passed`);

    process.exit(results.every(result => result.ok) ? 0 : 1);
}


main().catch(error => {

    console.error(error);
    process.exit(1);
});
