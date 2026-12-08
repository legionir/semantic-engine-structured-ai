"use strict";

/*
| e2e.test.js: RT-02 — a plan-only request, then its execution (task4a/4b).
|
| 4a: a plain-language "only the plan, no code yet" request starts in plan
|     mode without the composer toggle. A write the model tries anyway is
|     refused, nothing in the workspace changes, and the whole plan text
|     reaches the operator, not a summary of it.
| 4b: the next request ("execute the plan") is not plan mode: the same
|     write runs.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");


const PLAN_TEXT = [
    "Plan: add a greeting module",
    "1. Create greeting.js exporting greet(name).",
    "2. Cover greet() with a unit test in greeting.test.js.",
    "3. Wire greet() into the CLI banner.",
    "Open question: should the greeting be localised?"
].join("\n");

const PLAN_MARKER = "Plan mode is on.";


function writeGreeting(action) {
    return action({
        action: "tool_call",
        tool_calls: [{
            id: "write_1",
            name: "fs_write",
            arguments: { path: "greeting.js", content: "module.exports.greet = name => `hello ${name}`;\n" },
            depends_on: []
        }]
    });
}


module.exports = async function planOnlyThenExecutionCases({ action, finalAction, runAgent, startStub, test }) {

    const asText = request => JSON.stringify(request.messages);

    await test("task4a: a plan-only request delivers the full plan and changes nothing (RT-02)", async () => {

        const stub = await startStub((request, index) => {
            if (index === 1) return { message: writeGreeting(action) };
            return { message: finalAction(PLAN_TEXT) };
        });

        const run = await runAgent(stub.port, {
            AGENT_TASK: "Only write a plan for adding a greeting module; do not write any code yet."
        });

        await stub.close();

        try {
            assert.equal(run.code, 0, run.stdout + run.stderr);
            const [first, second] = stub.state.requests;
            assert.ok(asText(first).includes(PLAN_MARKER), "the run started in plan mode without the toggle");

            const refused = second.messages.find(message => message.role === "tool" && message.tool_call_id === "write_1") ||
                second.messages.find(message => typeof message.content === "string" && message.content.includes("write_1"));
            assert.ok(refused, "the refused write was reported back to the model");
            assert.match(String(refused.content), /plan mode/);

            assert.equal(fs.existsSync(path.join(run.workspace, "greeting.js")), false, "no file was written");
            assert.equal(fs.readFileSync(path.join(run.workspace, "notes.txt"), "utf8"), "alpha\nbeta\ngamma\n");

            for (const line of PLAN_TEXT.split("\n")) {
                assert.ok(run.stdout.includes(line), `the plan line "${line}" reached the operator`);
            }
        } finally {
            run.cleanup();
        }
    });

    await test("task4b: executing the plan is not plan mode, and the write runs (RT-02)", async () => {

        const stub = await startStub((request, index) => {
            if (index === 1) return { message: writeGreeting(action) };
            return { message: finalAction("greeting.js written") };
        });

        const run = await runAgent(stub.port, {
            AGENT_TASK: "Execute the plan: create greeting.js with greet(name)."
        });

        await stub.close();

        try {
            assert.equal(run.code, 0, run.stdout + run.stderr);
            assert.equal(asText(stub.state.requests[0]).includes(PLAN_MARKER), false, "no plan mode on execution");
            assert.match(fs.readFileSync(path.join(run.workspace, "greeting.js"), "utf8"), /greet/);
            assert.match(run.stdout, /greeting\.js written/);
        } finally {
            run.cleanup();
        }
    });
};
