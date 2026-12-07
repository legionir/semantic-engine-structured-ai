"use strict";

/*
| RT-17 (R4, R15, R35): the orchestrator coordinates; the implementation
| sub-agents write the project files. When Main writes project files
| directly while the plan still has open steps, the runtime says so once,
| as a runtime_notice naming the owning profiles.
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const engineContext = require(path.join(REPO, "agent", "runtime", "engineContext"));
const RunState = require(path.join(REPO, "agent", "runtime", "RunState"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

async function main() {

    engineContext.bind({
        settings: { get: () => undefined },
        mayDelegate: definition => definition === "delegating",
        currentPlanSummary: () => null
    });

    const planSummary = {
        exists: true,
        pending: 2,
        in_progress: 1,
        assigned_open_steps: [{ id: "step_2", agent: "implementation" }]
    };

    /* RT-17: results come from the real graph runner, shaped as in
       production: {id, name, success, result: {path, ...}} */
    const { createToolGraphRunner } = require(path.join(REPO, "agent", "runtime", "ToolGraphRunner"));
    const graphParts = require(path.join(REPO, "agent", "runtime", "ToolGraphExecutor"));
    const events = { emit() {} };
    const stubHost = {
        settings: { get: key => (key === "MAX_PARALLEL_TOOLS" ? 4 : undefined) },
        events,
        logLine() {},
        logObject() {},
        keepDeclaredArguments: (name, args) => ({ arguments: args, dropped: [] }),
        POLICY_ENGINE: { enforce: async () => {} },
        enforceCrossProjectWrite: async () => {},
        assertRunActive() {},
        currentRun: () => null,
        AgentRunContext: class {},
        effectiveProject: () => null,
        projectIdOf: () => null,
        toolRuntime: {
            executeTool: async (name, args) => {
                if (name === "fs_read") return { path: args.path, content: "x" };
                if (args.path === "src/failed.js") throw new Error("disk full");
                /* the real fs_write / fs_edit result shape */
                return { path: args.path, bytes_written: 1, replaced: { previous_bytes: 0 } };
            }
        }
    };
    engineContext.bind({
        mayDelegate: definition => definition === "delegating",
        currentPlanSummary: () => null,
        parseArguments: value => (typeof value === "string" ? JSON.parse(value) : value || {}),
        repairMarkdownPathArguments: (name, args) => ({ arguments: args, repaired_fields: [] }),
        ...stubHost
    });
    const runGraph = createToolGraphRunner({
        host: () => stubHost,
        assertToolAllowed: () => {},
        normalizeToolCalls: graphParts.normalizeToolCalls,
        describeGraph: graphParts.describeGraph,
        executeDependencyGraph: graphParts.executeDependencyGraph,
        resolveArgumentReferences: graphParts.resolveArgumentReferences,
        appendToolConversation: graphParts.appendToolConversation
    });
    let callSeq = 0;
    const graphResults = async calls => {
        const toolCalls = calls.map(([name, filePath]) => ({ id: `c${++callSeq}`, name, arguments: { path: filePath, content: "x" } }));
        const out = await runGraph(toolCalls, null, "test");
        return { results: out, toolCalls };
    };

    const sample = await graphResults([["fs_write", "src/store.js"]]);
    const shape = sample.results[0];
    const write = () => shape;

    await test("graph results carry the path under result, not at the top", () => {
        assert.equal(shape.success, true);
        assert.equal(shape.name, "fs_write");
        assert.equal(shape.path, undefined, "no top-level path in production");
        assert.equal(shape.result.path, "src/store.js");
    });

    await test("a failed or non-write call never earns a notice", async () => {
        const progress = {};
        const failed = await graphResults([["fs_write", "src/failed.js"]]);
        assert.equal(failed.results[0].success, false);
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", failed.results, planSummary, failed.toolCalls),
            null,
            "a failed write is not a write"
        );
        const read = await graphResults([["fs_read", "src/store.js"]]);
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", read.results, planSummary, read.toolCalls),
            null,
            "a read is not a write"
        );
        assert.equal(progress.mainWriteNotices, undefined, "nothing was recorded");
    });

    await test("the notice fires once, only for a delegating Main with an open plan", () => {
        const progress = {};

        const withoutPlan = { exists: false, pending: 0, in_progress: 0 };
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [write("src/store.js")], withoutPlan),
            null,
            "no open plan, no notice"
        );

        const notice = RunState.noticeMainDirectWrite(progress, "delegating", [write("src/store.js")], planSummary);
        assert.ok(notice, "the first direct write with an open plan earns a notice");
        assert.equal(progress.mainWriteNotices, 1);

        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [write("src/other.js")], planSummary),
            null,
            "the second write stays silent"
        );

        assert.equal(
            RunState.noticeMainDirectWrite({}, "solo", [write("src/solo.js")], planSummary),
            null,
            "a profile that may not delegate is never nudged"
        );
    });

    await test("the notice is a runtime_notice naming the owning profiles", async () => {
        const both = await graphResults([["fs_write", "src/store.js"], ["fs_edit", "README.md"]]);
        const notice = RunState.noticeMainDirectWrite({}, "delegating", both.results, planSummary, both.toolCalls);

        assert.equal(notice.role, "user");
        assert.equal(notice.runtime, true, "marked as a runtime message at creation");
        const parsed = JSON.parse(notice.content);
        assert.equal(parsed.type, "runtime_notice");
        assert.equal(parsed.notice, "main_direct_write");
        assert.deepEqual(parsed.written, ["src/store.js", "README.md"]);
        assert.ok(/implementation/.test(parsed.instruction), "the assigned profile is named");
        assert.equal(parsed.assigned_open_steps.length, 1, "the open assigned steps travel along");
    });

    await test("the call's arguments.path is the fallback when the result has no path", () => {
        const notice = RunState.noticeMainDirectWrite({}, "delegating",
            [{ id: "e1", name: "fs_edit", success: true, result: { replacements: 1 } }],
            planSummary,
            [{ id: "e1", name: "fs_edit", arguments: JSON.stringify({ path: "src/edited.js" }) }]);
        assert.deepEqual(JSON.parse(notice.content).written, ["src/edited.js"]);
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);

}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
