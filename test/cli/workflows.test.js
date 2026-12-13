"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createCliWorkflows, runOptionConflict, runOptionsFor } = require("../../agent/cli/CliWorkflows");
const { parseArguments } = require("../../agent/cli/ArgParser");
const EXIT = { SUCCESS: 0, FAILED: 1, BUDGET: 4, INTERRUPTED: 130 };
const { runUntilDone } = createCliWorkflows({ EXIT });
const complete = { exists: true, steps: 2, done: 2, blocked: 0, complete: true };
const pending = { ...complete, done: 0, complete: false };
const progress = { ...pending, done: 1 };
const good = { response: { content: "Done" } };

function fakeRuntime(plans, actions) {
    let inProject = false;
    const selected = { id: "example", dataRoot: "dummy" };
    const calls = [];
    return {
        calls,
        resolveRunProjectContext(options) { assert.equal(options.projectId, selected.id); return selected; },
        runWithProject(project, fn) {
            assert.equal(project, selected);
            inProject = true;
            try { return fn(); } finally { inProject = false; }
        },
        currentPlanSummary() { assert.equal(inProject, true); return plans.shift(); },
        async runAgent(options) { calls.push(options); return actions.shift(); },
        isRunCancelled: () => false
    };
}

test("every CLI cycle has the same scoped run configuration and reads that project's plan", async () => {
    const options = { untilDone: true, maxCycles: 2, project: "example", goal: "verified", maxCost: 0.25 };
    const runtime = fakeRuntime([pending, progress, progress, complete], [good, good]);
    assert.equal(await runUntilDone(runtime, options, "First task"), EXIT.SUCCESS);
    assert.deepEqual(runtime.calls[0], { projectId: "example", goal: "verified", max_cost_usd: 0.25, task: "First task" });
    assert.deepEqual(runtime.calls[1], { ...runtime.calls[0], task: "Continue the plan: read it, take the next open step, verify it, and record the result." });
    assert.deepEqual(runOptionsFor({ planMode: true }), { plan_mode: true });
    assert.match(runOptionConflict(parseArguments(["--until-done", "--plan"])), /cannot be combined/);
    assert.match(runOptionConflict(parseArguments(["--until-done", "--json-schema", "result.json"])), /cannot be combined/);
    assert.match(runOptionConflict(parseArguments(["--until-done", "--max-cycles", "1.5"])), /positive integer/);
});

test("only healthy results with a complete plan succeed, and exhaustion has a nonzero exit", async () => {
    const options = { untilDone: true, maxCycles: 1, project: "example" };
    const before = process.listenerCount("SIGINT");
    assert.equal(await runUntilDone(fakeRuntime([pending, progress], [good]), options, "Task"), EXIT.FAILED);
    assert.equal(await runUntilDone(fakeRuntime([pending, { exists: false }], [good]), options, "Task"), EXIT.FAILED);
    assert.equal(await runUntilDone(fakeRuntime([pending, complete], [{ error: { code: "GENERIC", message: "fixture result" } }]), options, "Task"), EXIT.FAILED);
    assert.equal(await runUntilDone(fakeRuntime([pending], [{ ...good, stop_reason: "cost_cap" }]), options, "Task"), EXIT.BUDGET);
    assert.equal(process.listenerCount("SIGINT"), before);
});

test("discussion reaches the engine with only fake dependencies", async () => {
    let received;
    const callAI = () => assert.fail("not invoked by the fake engine");
    const { runDiscussion } = createCliWorkflows({
        EXIT,
        fail: message => assert.fail(message),
        loadDiscussion: () => ({
            PERSONAS: [{ id: "example" }],
            DiscussionEngine: class {
                constructor(config) { received = config; }
                async run() { return { total_rounds: 0 }; }
            },
            createLlmCaller: dependencies => dependencies.callAI,
            transcriptRepository: {}
        })
    });
    const runtime = {
        callAI,
        projects: {
            registry: () => ({ get: () => "fake-record" }),
            createProjectContext: () => ({ workspaceRoot: "/tmp/example", dataRoot: "/tmp/example-data", projectId: "local", projectName: "Example" })
        },
        settings: { get: () => 1 }
    };
    const code = await runDiscussion(runtime, { positional: ["Review", "this"], personas: ["example"], project: "local", quiet: true });
    assert.equal(code, EXIT.SUCCESS);
    assert.equal(received.task, "Review this");
    assert.equal(received.projectId, "local");
    assert.equal(received.llmCaller, callAI);
});


test("headless schema validation is strict, local and Draft 7 aware", () => {
    const Headless = require("../../agent/cli/HeadlessOutput");
    const schema = {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        properties: { values: { $ref: "#/definitions/list" } },
        required: ["values"],
        definitions: { list: { type: "array", items: { type: "string" }, uniqueItems: true } }
    };
    assert.deepEqual(Headless.validate({ values: ["one", "two"] }, schema), []);
    assert.match(Headless.validate({ values: ["one", "one"] }, schema)[0], /duplicate/);
    assert.throws(() => Headless.validate({}, { $ref: "https://schemas.example.invalid/missing.json" }), /resolve reference/);
    assert.throws(() => Headless.validate({}, { type: "object", unsupported: true }), /unknown keyword/);
    assert.equal(Headless.checkOutput({ response: { content: 'prefix {"values":["one"]}' } }, schema).ok, false);
});
