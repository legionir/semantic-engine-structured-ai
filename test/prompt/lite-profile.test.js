"use strict";

/*
| Plan P1: AGENT_PROFILE=lite.
|   - the first request is at most 16 KB, with the twelve lite tools, one
|     short prompt, no skill/persona/agent lists and no response schema;
|   - the full profile is unchanged (57 tools, the schema, the lists);
|   - a ten-step task runs to the end in lite, with native tool calls and a
|     plain-text final answer, and a tool outside the profile is refused.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const WORKSPACE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p1-lite-")));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "p1-lite-home-"));
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_RUN_MS = "60000";

const git = args => execFileSync("git", args, { cwd: WORKSPACE, stdio: "pipe" });
git(["init", "-q"]);
git(["config", "user.email", "lite@example.invalid"]);
git(["config", "user.name", "lite"]);
fs.writeFileSync(path.join(WORKSPACE, "greet.js"), "module.exports = name => `Hello ${name}`;\n");
git(["add", "."]);
git(["commit", "-q", "-m", "init"]);

const REPO = path.resolve(__dirname, "..", "..");
const LiteProfile = require(path.join(REPO, "agent", "prompt", "LiteProfile"));
const ToolLoad = require(path.join(REPO, "agent", "prompt", "ToolLoad"));
const LITE_TOOLS = ["fs_read", "fs_list", "fs_write", "fs_edit", "apply_patch", "terminal_exec", "git_status", "git_diff", "plan_get", "plan_set", "plan_update", "skill_get"];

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

const typeOf = message => {
    try {
        return JSON.parse(message.content).type || "json";
    } catch {
        return message.role === "system" ? "text" : message.role;
    }
};

let calls = 0;
function native(name, args) {
    calls += 1;
    return { role: "assistant", content: null, tool_calls: [{ id: `call_${calls}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    let script = [];
    const requests = [];

    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            requests.push(JSON.parse(body));
            const next = script.shift() || { role: "assistant", content: "done" };
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ choices: [{ message: next, finish_reason: next.tool_calls ? "tool_calls" : "stop" }] }));
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    runtime.settings.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    runtime.settings.set("ENDPOINT_MAIN_MODEL", "stub-model");

    await test("L1 defaults to the lite profile while deeper layers remain full", async () => {
        const original = runtime.settings.get("ENDPOINT_L1_PROFILE");
        const definition = {
            name: "test_specialist",
            tools: ["*"],
            skills: ["testing"],
            delegation: { enabled: true, max_depth: 2, max_children: 3 }
        };

        assert.equal(LiteProfile.isLite("L1"), true);
        assert.equal(LiteProfile.isLite("L2"), false);

        const profile = LiteProfile.applyToAgentProfile(definition, "L1");
        assert.deepStrictEqual(profile.tools, LITE_TOOLS);
        assert.deepStrictEqual(profile.skills, []);
        assert.equal(profile.delegation.enabled, false);
        assert.equal(profile.delegation.max_depth, 0);
        assert.equal(profile.delegation.max_children, 0);

        runtime.settings.set("ENDPOINT_L1_PROFILE", "full");
        assert.equal(LiteProfile.isLite("L1"), false);
        assert.strictEqual(LiteProfile.applyToAgentProfile(definition, "L1"), definition);
        runtime.settings.set("ENDPOINT_L1_PROFILE", original);
    });

    await test("lean tool declarations include only the task-relevant deferred category", async () => {
        const declarations = [
            ...Object.keys(ToolLoad.CATEGORY_OF).map(name => ({ type: "function", function: { name } })),
            { type: "function", function: { name: "fs_read" } }
        ];

        const dashboard = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Create a dashboard widget for sales." }]
        });
        const dashboardNames = dashboard.declarations.map(item => item.function.name);
        assert.ok(dashboardNames.includes("dashboard_widget_save"));
        assert.ok(!dashboardNames.includes("mcp_build"));
        assert.ok(dashboard.deferred.includes("mcp_build"));

        const mcp = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Add an MCP tool server connector." }]
        });
        const mcpNames = mcp.declarations.map(item => item.function.name);
        assert.ok(mcpNames.includes("mcp_build"));
        assert.ok(!mcpNames.includes("schedule_create"));

        const previouslyUsed = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [
                { role: "user", content: "Read a file." },
                { role: "assistant", tool_calls: [{ function: { name: "schedule_create" } }] }
            ]
        });
        assert.ok(previouslyUsed.declarations.some(item => item.function.name === "schedule_create"));
    });

    runtime.settings.set("TOOL_DECLARATIONS", "full");

    await test("the full profile is unchanged: every tool, the schema and the lists", async () => {
        requests.length = 0;
        script = [{ role: "assistant", content: JSON.stringify({ action: "final", response: "hi" }) }];
        await runtime.runAgent({ task: "say hi" });
        const first = requests[0];
        assert.equal(first.tools.length, runtime.resolveTools("*", "main_agent").length + 1);
        assert.equal(first.response_format, undefined, "native mode omits the schema");
        assert.ok(first.tools.some(tool => tool.function?.name === "final_answer"), "native mode exposes final_answer");
        const types = first.messages.map(typeOf);
        for (const type of ["available_skills", "available_personas", "available_agents"]) assert.ok(types.includes(type), `full keeps ${type}`);
        assert.ok(first.messages[1].content.startsWith("EXECUTION RULES"));
    });

    runtime.settings.reset("TOOL_DECLARATIONS");
    runtime.settings.set("AGENT_PROFILE", "lite");

    await test("lite: the first request is at most 16 KB with the twelve tools and no lists or schema", async () => {
        requests.length = 0;
        script = [{ role: "assistant", content: "Hi!" }];
        const action = await runtime.runAgent({ task: "say hi" });
        assert.equal(action.error, null);
        assert.equal(requests.length, 1, "a plain answer ends the run");
        const first = requests[0];
        const size = Buffer.byteLength(JSON.stringify(first));
        console.log(`       lite first request ${size} bytes`);
        assert.ok(size <= 16 * 1024, `${size} bytes`);
        assert.deepStrictEqual(first.tools.map(tool => tool.function.name).sort(), LITE_TOOLS.slice().sort());
        assert.equal(first.response_format, undefined);
        const types = first.messages.map(typeOf);
        for (const type of ["available_skills", "available_personas", "available_agents"]) assert.ok(!types.includes(type), `lite drops ${type}`);
        assert.ok(first.messages[0].content.startsWith("You are a coding agent"));
        assert.ok(!first.messages.some(message => String(message.content).startsWith("EXECUTION RULES")));
        assert.equal(types.at(-1), "run_status");
    });

    await test("lite: a ten-step task runs to the end; a tool outside the profile is refused", async () => {
        requests.length = 0;
        const events = [];
        const listener = event => events.push(event);
        runtime.events.bus.on("event", listener);

        script = [
            native("plan_set", { objective: "add a farewell", phases: [{ id: "P1", title: "work", steps: [{ id: "P1.1", title: "write" }, { id: "P1.2", title: "verify" }] }] }),
            native("fs_list", { path: "." }),
            native("fs_read", { path: "greet.js" }),
            native("fs_delete", { path: "greet.js" }),
            native("fs_write", { path: "bye.js", content: "module.exports = name => `Bye ${name}`;\n" }),
            native("fs_edit", { path: "greet.js", old_text: "Hello", new_text: "Hi" }),
            native("terminal_exec", { command: `node -e "console.log(require('./bye.js')('Ada'))"` }),
            native("git_status", {}),
            native("git_diff", { cwd: WORKSPACE }),
            native("plan_update", { updates: [{ id: "P1.1", status: "done", evidence: "bye.js written, greet.js edited" }, { id: "P1.2", status: "done", evidence: "node printed Bye Ada" }] }),
            { role: "assistant", content: "Added bye.js and changed the greeting; node printed Bye Ada." }
        ];

        const action = await runtime.runAgent({ task: "add a farewell module and change the greeting" });
        runtime.events.bus.off?.("event", listener);

        assert.equal(action.error, null, JSON.stringify(action.error));
        assert.equal(requests.length, 11, "ten tool turns and the answer");
        assert.match(JSON.stringify(action.response), /Bye Ada/);
        assert.equal(fs.readFileSync(path.join(WORKSPACE, "bye.js"), "utf8"), "module.exports = name => `Bye ${name}`;\n");
        assert.match(fs.readFileSync(path.join(WORKSPACE, "greet.js"), "utf8"), /`Hi \$\{name\}`/);

        const toolResult = (index, id) => requests[index].messages.find(message => message.role === "tool" && message.tool_call_id === id);
        assert.match(JSON.parse(toolResult(4, "call_4").content).error.message, /"fs_delete" is not allowed for this agent/, "fs_delete is refused");
        assert.ok(fs.existsSync(path.join(WORKSPACE, "greet.js")), "the refused delete did nothing");
        assert.match(toolResult(7, "call_7").content, /Bye Ada/);
        assert.match(toolResult(9, "call_9").content, /\+module.exports = name => `Hi \$\{name\}`/);

        const plan = JSON.parse(requests[10].messages.at(-1).content).plan;
        assert.equal(plan.exists, true);
        assert.equal(plan.pending + plan.in_progress, 0, "the plan is complete");
        assert.ok(!events.some(event => event.type === "run:malformed"), "nothing was unreadable");
    });

    runtime.settings.reset("AGENT_PROFILE");
    server.close();

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
