"use strict";

/*
| Plan P3: the fifteen answer shapes a small model commonly produces are
| each accepted in one request: no correction request is sent, and every
| rewrite is reported as an action:repaired event naming the shape.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "p3-shapes-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = process.env.STRUCTURED_AI_DATA_HOME || fs.mkdtempSync(path.join(os.tmpdir(), "p3-shapes-home-"));
process.env.MAX_RUN_MS = "20000";
process.env.MAX_REQUEST_MS = "10000";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";

fs.writeFileSync(path.join(WORKSPACE, "notes.txt"), "alpha\n");

const REPO = path.resolve(__dirname, "..", "..");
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

const read = { path: "notes.txt" };
const ENVELOPE_NULLS = { delegations: null, response: null, data: null, error: null, performed: null };
const canonicalCall = { version: "1.0", action: "tool_call", tool_calls: [{ id: "c1", name: "fs_read", arguments: read, depends_on: [] }], ...ENVELOPE_NULLS };

/* name → [assistant content, expected action, expected repairs] */
const SHAPES = [
    ["canonical envelope", JSON.stringify(canonicalCall), "tool_call", []],
    ["code fence", "```json\n" + JSON.stringify(canonicalCall) + "\n```", "tool_call", []],
    ["arguments as a string", JSON.stringify({ ...canonicalCall, tool_calls: [{ id: "c1", name: "fs_read", arguments: JSON.stringify(read), depends_on: [] }] }), "tool_call", []],
    ["missing version", JSON.stringify({ ...canonicalCall, version: undefined }), "tool_call", []],
    ["text with the JSON", `Let me read it. ${JSON.stringify(canonicalCall)}`, "tool_call", []],
    ["{name, arguments}", JSON.stringify({ name: "fs_read", arguments: read }), "tool_call", ["bare_call", "missing_id"]],
    ["<tool_call> tag", `<tool_call>\n${JSON.stringify({ name: "fs_read", arguments: read })}\n</tool_call>`, "tool_call", ["tool_call_tag", "missing_id"]],
    ["one object instead of an array", JSON.stringify({ ...canonicalCall, tool_calls: { id: "c1", name: "fs_read", arguments: read } }), "tool_call", ["single_call_object"]],
    ["a call without id", JSON.stringify({ ...canonicalCall, tool_calls: [{ name: "fs_read", arguments: read }] }), "tool_call", ["missing_id"]],
    ["args instead of arguments", JSON.stringify({ ...canonicalCall, tool_calls: [{ id: "c1", name: "fs_read", args: read }] }), "tool_call", ["args_alias"]],
    ["a trailing comma", JSON.stringify(canonicalCall).replace(/}]/, "},]").replace(/"performed":null}/, "\"performed\":null,}"), "tool_call", ["trailing_comma"]],
    ["{tool, parameters}", JSON.stringify({ tool: "fs_read", parameters: read }), "tool_call", ["tool_parameters", "missing_id"]],
    ["final without type", JSON.stringify({ action: "final", response: { content: "done" } }), "final", ["final_without_type"]],
    ["response as a string", JSON.stringify({ action: "final", response: "done" }), "final", ["response_string"]],
    ["plain text", "Hello! How can I help you today?", "final", ["plain_text"]]
];


function reply(content) {
    return { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] };
}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const events = require(path.join(REPO, "agent", "events"));

    const stub = { requests: [], first: null };
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            const parsed = JSON.parse(body);
            stub.requests.push(parsed);
            const sawTool = parsed.messages.some(message => message.role === "tool" || /"tool_call_id"|alpha/.test(typeof message.content === "string" ? message.content : ""));
            const content = stub.requests.length === 1 ? stub.first : JSON.stringify({ version: "1.0", action: "final", tool_calls: null, delegations: null, response: { type: "text", content: sawTool ? "read it" : "done" }, data: null, error: null, performed: null });
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(reply(content)));
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    runtime.settings.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    runtime.settings.set("ENDPOINT_MAIN_MODEL", "stub-model");

    for (const [name, content, expectedAction, expectedRepairs] of SHAPES) {

        await test(`accepted without a correction: ${name}`, async () => {

            stub.requests = [];
            stub.first = content;
            const captured = [];
            const listen = event => captured.push(event);
            events.bus.on("event", listen);

            let outcome;
            try {
                outcome = await runtime.runAgent({ task: `shape: ${name}` });
            } finally {
                events.bus.off("event", listen);
            }

            const corrections = captured.filter(event => ["run:malformed", "run:correction"].includes(event.type));
            assert.deepEqual(corrections.map(event => event.code || event.type), [], "no correction request");
            /* a tool call needs exactly one more request (with the result); a final none */
            assert.equal(stub.requests.length, expectedAction === "tool_call" ? 2 : 1, `requests sent: ${stub.requests.length}`);

            const repaired = captured.filter(event => event.type === "action:repaired");
            if (expectedRepairs.length === 0) {
                assert.equal(repaired.length, 0);
            } else {
                assert.equal(repaired.length, 1, "one action:repaired event");
                assert.deepEqual([...repaired[0].repairs].sort(), [...expectedRepairs].sort());
                assert.equal(repaired[0].action, expectedAction);
                for (const field of ["seq", "type", "at", "run_id", "scope"]) assert.ok(field in repaired[0], `envelope field ${field}`);
            }

            if (expectedAction === "tool_call") {
                const ends = captured.filter(event => event.type === "tool:end" && event.name === "fs_read");
                assert.equal(ends.length, 1);
                assert.equal(ends[0].success, true);
                assert.match(ends[0].result.content, /^alpha\s*$/);
                assert.equal(outcome.error, null);
                assert.equal(outcome.response.content, "read it");
            }
        });
    }

    await test("near misses that are not answers still get the correction path", () => {
        const attempt = text => runtime.readModelAction(reply(text));
        assert.throws(() => attempt("Here: {\"foo\": 1}"), /neither structured JSON/);
        assert.throws(() => attempt(JSON.stringify({ name: "no_such_tool", arguments: {} })), /./);
        assert.throws(() => runtime.readModelAction({ choices: [{ message: { role: "assistant", content: "I will now" }, finish_reason: "length" }] }), /./, "a cut-off answer is not a final");
    });

    /* plan P4: the reminder stays where more work is expected */
    await test("P4: a direct answer costs one request; an open plan still gets the reminder", async () => {

        const nudges = [];
        const listen = event => { if (event.type === "run:nudge") nudges.push(event); };
        events.bus.on("event", listen);

        try {
            assert.equal(runtime.settings.get("MAX_EMPTY_FINAL_NUDGES"), 0, "the default is 0");
            stub.requests = [];
            stub.first = JSON.stringify({ action: "final", response: "hi" });
            await runtime.runAgent({ task: "say hi" });
            assert.equal(stub.requests.length, 1, "say hi: one request");
            assert.equal(nudges.length, 0);

            const tools = require(path.join(REPO, "agent", "tools"));
            await tools.executeTool("plan_set", {
                objective: "two steps",
                phases: [{ id: "p1", title: "work", steps: [{ id: "s1", title: "first", agent: null, status: "pending" }, { id: "s2", title: "second", agent: null, status: "pending" }] }]
            }, { agent: "main_agent" });
            runtime.settings.set("MAX_PLAN_CONTINUATIONS", 0);
            stub.requests = [];
            stub.first = JSON.stringify({ action: "final", response: "nothing to do" });
            await runtime.runAgent({ task: "carry on" });
            assert.equal(nudges.length, 1, "the open plan hands the empty final back once");
            assert.equal(stub.requests.length, 2);
        } finally {
            events.bus.off("event", listen);
            runtime.settings.reset("MAX_PLAN_CONTINUATIONS");
        }
    });

    server.close();
    runtime.settings.reset("AGENT_BASE_URL");
    runtime.settings.reset("ENDPOINT_MAIN_MODEL");
    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
