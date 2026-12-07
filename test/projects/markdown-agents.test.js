"use strict";

/*
|--------------------------------------------------------------------------
| Markdown agent definitions (roadmap P5-01)
|--------------------------------------------------------------------------
|
|   frontmatter: scalars, [a, b] and "- item" lists, comments
|   a file becomes a profile with its own persona; unknown tools and
|   skills are left out and reported; unsupported keys are warnings;
|   main_agent cannot be redefined
|   a project agent replaces the registry agent of the same name, and a
|   run delegates to it with its instructions and only its tools
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "md-agents-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "md-agents-data-"));

Object.assign(process.env, {
    WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", TOOL_PROTOCOL: "both",
    MAX_EMPTY_FINAL_NUDGES: "0", ENDPOINT_MAIN_MODEL: "test-model", ENDPOINT_L1_MODEL: "test-model", AGENT_APPROVAL: "auto", PROCESS_SANDBOX_MODE: "test"
});

const REPO = path.resolve(__dirname, "..", "..");
const { parseFrontmatter, toProfile, createProjectAgents } = require(path.join(REPO, "agent", "registry", "MarkdownAgents"));

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


const REVIEWER = `---
name: reviewer
description: Reviews a change for bugs   # a comment
tools: [fs_read, fs_list, made_up_tool]
skills:
  - codebase_analysis
  - not_a_skill
model: inherit
temperature: 0.2
maxTurns: 4
permissionMode: plan
---
You are a strict reviewer. Say REVIEWED when you are done.
`;

const known = { tools: new Set(["fs_read", "fs_list", "fs_write", "fs_delete"]), skills: new Set(["codebase_analysis"]) };


async function main() {

    await test("frontmatter: scalars, inline and block lists, comments", async () => {

        const { data, body } = parseFrontmatter(REVIEWER);

        assert.deepStrictEqual(data.tools, ["fs_read", "fs_list", "made_up_tool"]);
        assert.deepStrictEqual(data.skills, ["codebase_analysis", "not_a_skill"]);
        assert.strictEqual(data.description, "Reviews a change for bugs");
        assert.strictEqual(data.temperature, 0.2);
        assert.strictEqual(data.maxTurns, 4);
        assert.match(body, /^You are a strict reviewer/);
        assert.deepStrictEqual(parseFrontmatter("just text").data, {});
    });

    await test("a file becomes a profile; typos and unsupported keys are reported, not honoured", async () => {

        const { agent, persona, warnings } = toProfile(".agent/agents/reviewer.md", REVIEWER, known);

        assert.deepStrictEqual(agent.tools, ["fs_read", "fs_list"]);
        assert.deepStrictEqual(agent.skills, ["codebase_analysis"]);
        assert.deepStrictEqual([agent.model, agent.temperature, agent.max_turns, agent.delegation.enabled], ["auto-switch", 0.2, 4, false]);
        assert.deepStrictEqual([persona.name, agent.persona], ["project:reviewer", "project:reviewer"]);
        assert.match(persona.system_prompt, /strict reviewer/);
        assert.deepStrictEqual(warnings.map(line => line.replace(".agent/agents/reviewer.md: ", "")), [
            "\"permissionMode\" is not applied yet and was ignored",
            "unknown tool \"made_up_tool\" was left out",
            "unknown skill \"not_a_skill\" was left out"
        ]);

        const all = toProfile("xy.md", "---\ndisallowedTools: fs_delete, fs_write\n---\nHelp.", known).agent;
        assert.deepStrictEqual(all.tools, ["fs_read", "fs_list"], "no tools key: every tool but the disallowed ones");
        assert.strictEqual(all.name, "xy");

        assert.match(toProfile("main_agent.md", "Take over.", known).error, /main_agent cannot be redefined/);
        assert.match(toProfile("Bad Name.md", "x", known).error, /not a valid agent name/);
        assert.match(toProfile("empty.md", "---\nname: empty\n---\n", known).error, /instructions .* are empty/);
    });

    await test("a project agent replaces the registry's of the same name; files are read again when they change", async () => {

        const root = fs.mkdtempSync(path.join(os.tmpdir(), "md-agents-root-"));
        const dir = path.join(root, ".agent", "agents");
        const warnings = [];
        const agents = createProjectAgents({ known: () => known, onWarning: line => warnings.push(line) });
        const base = [{ name: "main_agent" }, { name: "testing", description: "registry" }];

        assert.strictEqual(agents.mergeList(base, root), base, "no folder: the registry as it is");

        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "testing.md"), "---\ndescription: project testing\n---\nRun the tests.");
        fs.writeFileSync(path.join(dir, "reviewer.md"), REVIEWER);

        const merged = agents.mergeList(base, root);
        assert.deepStrictEqual(merged.map(agent => [agent.name, agent.description]), [["main_agent", undefined], ["testing", "project testing"], ["reviewer", "Reviews a change for bugs"]]);
        assert.ok(agents.mergeMap(new Map(), root, "personas").has("project:testing"));
        assert.strictEqual(warnings.length, 3);

        agents.mergeList(base, root);
        assert.strictEqual(warnings.length, 3, "unchanged files are not read (or reported) again");

        fs.writeFileSync(path.join(dir, "testing.md"), "---\ndescription: changed\n---\nRun them twice.");
        fs.utimesSync(path.join(dir, "testing.md"), new Date(), new Date(Date.now() + 5000));
        assert.strictEqual(agents.mergeList(base, root)[1].description, "changed");

        removeTempDirs([root]);
    });

    await test("a run delegates to the project's agent, with its instructions and only its tools", async () => {

        const dir = path.join(WORKSPACE, ".agent", "agents");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "reviewer.md"), REVIEWER.replace("[fs_read, fs_list, made_up_tool]", "[fs_read, fs_list]"));

        const requests = [];
        const envelope = payload => ({ role: "assistant", content: JSON.stringify({ version: "1.0", tool_calls: null, data: null, error: null, delegations: null, response: null, ...payload }) });
        const model = http.createServer((req, res) => {
            let raw = "";
            req.on("data", chunk => (raw += chunk));
            req.on("end", () => {
                const body = JSON.parse(raw || "{}");
                const system = (body.messages || []).filter(message => message.role === "system").map(message => String(message.content)).join("\n");
                const sub = system.includes("strict reviewer");
                const delegated = (body.messages || []).some(message => String(message.content).includes("sub_agent_results"));
                requests.push({ sub, system, tools: (body.tools || []).map(tool => tool.function?.name) });
                const message = sub
                    ? envelope({ action: "final", response: { type: "text", content: "REVIEWED" } })
                    : delegated
                        ? envelope({ action: "final", response: { type: "text", content: "all reviewed" } })
                        : envelope({ action: "delegate", delegations: [{ id: "r1", agent: "reviewer", persona: null, skills: null, tools: null, task: "review the change", depends_on: [] }] });
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ choices: [{ message }] }));
            });
        });

        await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
        process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

        try {
            const runtime = require(path.join(REPO, "agent", "agent.js"));
            const action = await runtime.runAgent({ task: "review it" });

            assert.strictEqual(action.response.content, "all reviewed");

            const sub = requests.find(request => request.sub);
            assert.ok(sub, "the sub-agent was asked with the project's instructions");
            assert.match(sub.system, /Say REVIEWED when you are done/);
            assert.deepStrictEqual(sub.tools.sort(), ["fs_list", "fs_read"], "only the project agent's tools are offered");
        } finally {
            await new Promise(resolve => model.close(resolve));
        }
    });

    removeTempDirs([WORKSPACE, DATA_HOME]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} markdown agent checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
