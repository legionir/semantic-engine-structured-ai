"use strict";

/*
|---------------------------------------------------------------------------
| Agents over real HTTP (plan phase 4, items 34/38-42)
|---------------------------------------------------------------------------
|
|   the list carries three groups — internal, project, personas — each
|     with its layer, the model it actually executes on and that model's
|     source (item 34/36)
|   a project-scoped token sees only its own project's agents: no
|     internal group, no personas, no other project (item 34, D9)
|   editing an internal agent writes AGENT_OVERRIDES only: the effective
|     model changes at once, agents.json is byte-identical, no restart
|     (items 38/39); DELETE puts the default back
|   a project agent is created, read back through MarkdownAgents,
|     updated and deleted; a broken field is a 400 keyed by field and
|     nothing is written (items 40/41)
|   POST /api/projects/:id/agents is answered by the agents routes,
|     before the projects catch-all (item 42)
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");
const { useTestModels } = require("../helpers/test-models");

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const WORKSPACE = temp("agents-default-");
const ROOT_A = temp("agents-a-");
const ROOT_B = temp("agents-b-");
const DATA_HOME = temp("agents-data-");
const SCOPED = "scoped-token-agents-api";

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
useTestModels("test-model");
process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({
    [SCOPED]: { allowedProjects: ["prj-a"], permissions: ["project:read", "project:write"] }
});

const REPO = path.resolve(__dirname, "..", "..");
const results = [];
const sockets = new Set();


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


/* the seeded project agent of prj-a, written before the server starts */
function seedAgents() {

    fs.mkdirSync(path.join(ROOT_A, ".agent", "agents"), { recursive: true });
    fs.mkdirSync(path.join(ROOT_B, ".agent", "agents"), { recursive: true });

    fs.writeFileSync(
        path.join(ROOT_A, ".agent", "agents", "reviewer.md"),
        [
            "---",
            "name: reviewer",
            "description: Reviews diffs",
            "tools: fs_read, fs_list",
            "temperature: 0.2",
            "---",
            "Review the diff carefully.",
            ""
        ].join("\n")
    );

    fs.writeFileSync(
        path.join(ROOT_B, ".agent", "agents", "builder.md"),
        [
            "---",
            "name: builder",
            "description: Builds features",
            "---",
            "Build what the plan says.",
            ""
        ].join("\n")
    );
}


async function main() {

    seedAgents();

    const projects = require(path.join(REPO, "agent", "projects", "index.js"));

    projects.registry().register({ id: "prj-a", name: "Alpha", rootPath: ROOT_A });
    projects.registry().register({ id: "prj-b", name: "Beta", rootPath: ROOT_B });

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    runtime.settings.set("PROVIDERS", JSON.stringify([{ id: "p2", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", apiKey: "" }]));
    const { toolNames } = require(path.join(REPO, "web", "server", "console", "agent-records"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    /* PROV-1: a saved value without its provider is checked once the console listens */
    runtime.settings.set("ENDPOINT_L3_FALLBACKS", '["stray-model"]');
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const migration = await web.webServer.bareModelMigration;
    runtime.settings.reset("ENDPOINT_L3_FALLBACKS");
    const base = `http://127.0.0.1:${address.port}`;

    const agentsJson = path.join(REPO, "agent", "registry", "agents.json");
    const bytesBefore = fs.readFileSync(agentsJson);

    const api = async (method, url, body, token = web.token) => {
        const response = await fetch(`${base}${url}`, {
            method,
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };

    const names = {
        tools: new Set(toolNames(runtime)),
        skills: new Set(runtime.registries.SKILLS.map(skill => skill.name))
    };

    await test("the list carries three groups, each with its layer and executed model (item 34)", async () => {

        const anonymous = await fetch(`${base}/api/agents`);
        assert.strictEqual(anonymous.status, 401, "the list needs a token");

        const { status, body } = await api("GET", "/api/agents");
        assert.strictEqual(status, 200);

        assert.ok(Array.isArray(body.internal) && body.internal.length >= 20, `internal: ${body.internal.length}`);
        assert.ok(Array.isArray(body.project) && body.project.length >= 2, `project: ${body.project.length}`);
        assert.strictEqual(body.personas.length, 15, "the selectable specialists");
        assert.ok(body.known.tools.length >= 50 && body.known.tools.includes("fs_read"));
        assert.ok(body.known.skills.includes("git"));

        const main = body.internal.find(agent => agent.name === "main_agent");
        assert.deepStrictEqual(
            [main.kind, main.layer, main.persona, main.delegation.enabled, main.model_source],
            ["internal", "MAIN", "orchestrator", true, "layer"]
        );
        assert.ok(main.instructions.length > 100, "the orchestrator prompt is shown");
        assert.strictEqual(main.effective_model, "test-model", "the executed model is displayed");

        const analysis = body.internal.find(agent => agent.name === "code_analysis");
        assert.strictEqual(analysis.layer, "L1");
        assert.strictEqual(analysis.model, "auto-switch");
        assert.strictEqual(analysis.effective_model, "test-model");
        assert.strictEqual(analysis.model_source, "layer");
        assert.strictEqual(analysis.override, null);

        const reviewer = body.project.find(agent => agent.name === "reviewer");
        assert.deepStrictEqual(
            [reviewer.kind, reviewer.layer, reviewer.project_id, reviewer.project_name, reviewer.persona],
            ["project", "L1", "prj-a", "Alpha", "project:reviewer"]
        );
        assert.deepStrictEqual(reviewer.tools, ["fs_read", "fs_list"]);
        assert.strictEqual(reviewer.temperature, 0.2);
        assert.strictEqual(reviewer.effective_model, "test-model");

        const builder = body.project.find(agent => agent.name === "builder");
        assert.strictEqual(builder.project_id, "prj-b");

        for (const persona of body.personas) {
            assert.ok(["L1", "L2"].includes(persona.layer), `${persona.id} layer ${persona.layer}`);
            assert.strictEqual(persona.effective_model, "test-model");
            assert.strictEqual(persona.model_source, "layer");
        }
        assert.ok(!body.personas.some(persona => persona.id === "observer"), "the observer is not selectable");
    });

    await test("a project-scoped token sees only its own project's agents (item 34, D9)", async () => {

        const { status, body } = await api("GET", "/api/agents", undefined, SCOPED);
        assert.strictEqual(status, 200);
        assert.deepStrictEqual(body.internal, [], "no internal group");
        assert.deepStrictEqual(body.personas, [], "no personas");
        assert.deepStrictEqual(body.project.map(agent => agent.name), ["reviewer"], "only prj-a");
        assert.ok(body.known.tools.includes("fs_read"), "the known lists stay for the form");

        const names = await api("GET", "/api/projects/prj-a/agents", undefined, SCOPED);
        assert.equal(names.status, 200);
        assert.deepEqual(names.body, { schemaVersion: 1, project_id: "prj-a", agents: [{ name: "reviewer" }] });
        const otherNames = await api("GET", "/api/projects/prj-b/agents", undefined, SCOPED);
        assert.equal(otherNames.status, 403);

        const own = await api("GET", "/api/agents/reviewer", undefined, SCOPED);
        assert.strictEqual(own.status, 200);
        assert.strictEqual(own.body.agent.project_id, "prj-a");

        const internal = await api("GET", "/api/agents/code_analysis", undefined, SCOPED);
        assert.strictEqual(internal.status, 404, "an internal name is not found, not leaked");

        const other = await api("GET", "/api/agents/builder", undefined, SCOPED);
        assert.strictEqual(other.status, 404, "another project's agent is not found");
    });

    await test("the detail page returns every field the form edits", async () => {

        const internal = await api("GET", "/api/agents/code_analysis");
        assert.strictEqual(internal.status, 200);
        const entry = internal.body.agent;
        for (const key of [
            "name", "kind", "layer", "description", "persona", "delegation", "tools",
            "forbidden_tools", "skills", "maxTurns", "temperature", "model",
            "effective_model", "model_source", "override", "instructions"
        ]) {
            assert.ok(key in entry, `${key} is missing`);
        }
        assert.strictEqual(entry.project_id, undefined, "an internal agent has no project");

        const project = await api("GET", "/api/agents/reviewer");
        assert.strictEqual(project.status, 200);
        assert.strictEqual(project.body.agent.project_id, "prj-a");
        assert.strictEqual(project.body.agent.project_name, "Alpha");
        assert.strictEqual(project.body.agent.instructions, "Review the diff carefully.");

        const missing = await api("GET", "/api/agents/no-such-agent");
        assert.strictEqual(missing.status, 404);
        assert.strictEqual(missing.body.error, "agent not found");
    });

    await test("an override changes the effective model at once and agents.json stays byte-identical (items 38/39)", async () => {

        const refused = await api("PUT", "/api/agents/code_analysis", { model: "p2/m5" }, SCOPED);
        assert.strictEqual(refused.status, 403, "editing an internal agent needs the admin token");

        const put = await api("PUT", "/api/agents/code_analysis", { model: "p2/m5", temperature: 0.7 });
        assert.strictEqual(put.status, 200);
        assert.deepStrictEqual(
            [put.body.agent.effective_model, put.body.agent.model_source, put.body.agent.override],
            ["p2/m5", "agent", { model: "p2/m5", temperature: 0.7 }],
            "the response already shows the new model, no restart"
        );

        const again = await api("GET", "/api/agents/code_analysis");
        assert.strictEqual(again.body.agent.effective_model, "p2/m5");
        assert.strictEqual(again.body.agent.model_source, "agent");

        const badTemp = await api("PUT", "/api/agents/code_analysis", { temperature: 5 });
        assert.strictEqual(badTemp.status, 400);
        assert.match(badTemp.body.errors.temperature, /between 0 and 2/);

        const badModel = await api("PUT", "/api/agents/code_analysis", { model: 42 });
        assert.strictEqual(badModel.status, 400);
        assert.match(badModel.body.errors.model, /string/);

        /* PROV-1: an override without its provider is refused, naming the key */
        const bareModel = await api("PUT", "/api/agents/code_analysis", { model: "openrouter_p/stealth/tinsel-alpha" });
        assert.strictEqual(bareModel.status, 400);
        assert.match(bareModel.body.errors.model, /AGENT_OVERRIDES\[code_analysis\]\.model: .*does not name a provider/);
        assert.match(bareModel.body.errors.model, /PROVIDERS has: p2/);

        const unknown = await api("PUT", "/api/agents/not-a-real-agent", { model: "p2/m5" });
        assert.strictEqual(unknown.status, 404);

        const reset = await api("DELETE", "/api/agents/code_analysis");
        assert.strictEqual(reset.status, 200);
        assert.strictEqual(reset.body.agent.override, null);
        assert.strictEqual(reset.body.agent.effective_model, "test-model");
        assert.strictEqual(reset.body.agent.model_source, "layer");

        const scopedReset = await api("DELETE", "/api/agents/code_analysis", undefined, SCOPED);
        assert.strictEqual(scopedReset.status, 403);

        assert.ok(
            fs.readFileSync(agentsJson).equals(bytesBefore),
            "agents.json was not touched"
        );
    });

    await test("PROV-1: the console checks saved bare model values when it starts listening", async () => {
        /* p2's list cannot load here (port 9): the value is kept, not guessed or cleared */
        assert.deepStrictEqual(migration.map(item => [item.at, item.outcome]), [["ENDPOINT_L3_FALLBACKS[0]", "deferred"]]);
    });

    await test("the settings endpoint refuses a broken override map before writing it (item 38)", async () => {

        const scoped = await api("POST", "/api/settings", { key: "AGENT_OVERRIDES", value: "{}" }, SCOPED);
        assert.strictEqual(scoped.status, 403, "settings are admin-only");

        const array = await api("POST", "/api/settings", { key: "AGENT_OVERRIDES", value: "[]" });
        assert.strictEqual(array.status, 400);
        assert.match(array.body.error, /JSON object/);

        const scalar = await api("POST", "/api/settings", { key: "AGENT_OVERRIDES", value: '{"x": 5}' });
        assert.strictEqual(scalar.status, 400);
        assert.match(scalar.body.error, /must be an object/);

        const wrongType = await api("POST", "/api/settings", { key: "AGENT_OVERRIDES", value: '{"x": {"model": 42}}' });
        assert.strictEqual(wrongType.status, 400);
        assert.match(wrongType.body.error, /model must be a string/);

        const valid = await api("POST", "/api/settings", {
            key: "AGENT_OVERRIDES",
            value: '{"code_analysis":{"model":"p2/m5"}}'
        });
        assert.strictEqual(valid.status, 200);
        assert.strictEqual(valid.body.setting.source, "override");

        const seen = await api("GET", "/api/agents/code_analysis");
        assert.strictEqual(seen.body.agent.effective_model, "p2/m5", "the settings write is live");
        assert.strictEqual(seen.body.agent.model_error, null, "a resolving override has no warning");

        /* PROV-1: the settings route refuses a bare ref, naming the key */
        const stale = await api("POST", "/api/settings", {
            key: "AGENT_OVERRIDES",
            value: '{"code_analysis":{"model":"openrouter_p/stealth/tinsel-alpha"}}'
        });
        assert.strictEqual(stale.status, 400);
        assert.match(stale.body.error, /^AGENT_OVERRIDES\[code_analysis\]\.model: "openrouter_p\/stealth\/tinsel-alpha" does not name a provider/);
        assert.strictEqual(runtime.settings.get("AGENT_OVERRIDES"), '{"code_analysis":{"model":"p2/m5"}}', "nothing was written");

        /* one saved before that check (written straight to the store) is
           still surfaced with a fix, not only at run time */
        runtime.settings.set("AGENT_OVERRIDES", '{"code_analysis":{"model":"openrouter_p/stealth/tinsel-alpha"}}');
        const flagged = await api("GET", "/api/agents/code_analysis");
        assert.match(flagged.body.agent.model_error, /unknown provider id "openrouter_p"/);
        assert.match(flagged.body.agent.model_error, /Choose the model again/);

        const cleared = await api("POST", "/api/settings", { key: "AGENT_OVERRIDES", reset: true });
        assert.strictEqual(cleared.status, 200);

        /* the layer models and their fallbacks: the same 400, naming the key */
        const layer = await api("POST", "/api/settings", { key: "ENDPOINT_L2_MODEL", value: "openrouter_p/stealth/tinsel-alpha" });
        assert.strictEqual(layer.status, 400);
        assert.match(layer.body.error, /^ENDPOINT_L2_MODEL: .*does not name a provider/);
        const plain = await api("POST", "/api/settings", { key: "ENDPOINT_L2_MODEL", value: "gpt-4o" });
        assert.strictEqual(plain.status, 400, "a plain name with no explicit endpoint names no provider either");
        assert.match(plain.body.error, /^ENDPOINT_L2_MODEL: "gpt-4o"/);
        const fallback = await api("POST", "/api/settings", { key: "ENDPOINT_MAIN_FALLBACKS", value: '["p2/m5","default/m6"]' });
        assert.strictEqual(fallback.status, 400);
        assert.match(fallback.body.error, /^ENDPOINT_MAIN_FALLBACKS\[1\]: "default\/m6" does not name a provider/);
        assert.strictEqual(runtime.settings.sourceOf("ENDPOINT_L2_MODEL"), "environment", "nothing was written");
        const qualified = await api("POST", "/api/settings", { key: "ENDPOINT_MAIN_FALLBACKS", value: '["p2/m5"]' });
        assert.strictEqual(qualified.status, 200, "a qualified ref saves");
        assert.strictEqual((await api("POST", "/api/settings", { key: "ENDPOINT_MAIN_FALLBACKS", reset: true })).status, 200);

        const back = await api("GET", "/api/agents/code_analysis");
        assert.strictEqual(back.body.agent.effective_model, "test-model");
    });

    await test("a project agent is created, read back through MarkdownAgents, updated and deleted (item 40)", async () => {

        const created = await api("POST", "/api/projects/prj-a/agents", {
            name: "builder2",
            description: "Builds things",
            instructions: "Build it well.",
            tools: ["fs_read"],
            forbidden_tools: ["fs_delete"],
            skills: ["git"],
            temperature: 0.4,
            maxTurns: 10
        }, SCOPED);
        assert.strictEqual(created.status, 201);
        assert.deepStrictEqual(
            [created.body.agent.name, created.body.agent.kind, created.body.agent.layer, created.body.agent.persona],
            ["builder2", "project", "L1", "project:builder2"]
        );
        assert.strictEqual(created.body.agent.effective_model, "test-model");
        assert.deepStrictEqual(created.body.agent.forbidden_tools, ["fs_delete"]);

        const file = path.join(ROOT_A, ".agent", "agents", "builder2.md");
        assert.ok(fs.existsSync(file), "the markdown file was written");

        /* MarkdownAgents reads exactly what the API wrote (item 40) */
        const { toProfile } = require(path.join(REPO, "agent", "registry", "MarkdownAgents"));
        const profile = toProfile(".agent/agents/builder2.md", fs.readFileSync(file, "utf8"), names);
        assert.strictEqual(profile.error, undefined, JSON.stringify(profile.error));
        assert.deepStrictEqual(profile.warnings, [], "every tool and skill is known");
        assert.strictEqual(profile.agent.name, "builder2");
        assert.strictEqual(profile.agent.temperature, 0.4);
        assert.strictEqual(profile.agent.max_turns, 10);
        assert.deepStrictEqual(profile.agent.tools, ["fs_read"]);
        assert.deepStrictEqual(profile.agent.skills, ["git"]);

        const updated = await api("PUT", "/api/projects/prj-a/agents/builder2", {
            instructions: "Build it even better.",
            temperature: 0.5
        }, SCOPED);
        assert.strictEqual(updated.status, 200);
        assert.strictEqual(updated.body.agent.instructions, "Build it even better.");
        assert.strictEqual(updated.body.agent.temperature, 0.5);
        assert.match(fs.readFileSync(file, "utf8"), /Build it even better\./);

        const deleted = await api("DELETE", "/api/projects/prj-a/agents/builder2", undefined, SCOPED);
        assert.strictEqual(deleted.status, 200);
        assert.deepStrictEqual(deleted.body, { deleted: "builder2" });
        assert.ok(!fs.existsSync(file), "the file is gone");

        const list = await api("GET", "/api/agents");
        assert.ok(!list.body.project.some(agent => agent.name === "builder2"));

        const gone = await api("DELETE", "/api/projects/prj-a/agents/builder2", undefined, SCOPED);
        assert.strictEqual(gone.status, 404);
    });

    await test("an invalid project agent is refused field by field and nothing is written (item 41)", async () => {

        const dir = path.join(ROOT_A, ".agent", "agents");
        const before = fs.readdirSync(dir).sort();

        const cases = [
            [{ name: "Bad Name", instructions: "x" }, /a-z/],
            [{ name: "main_agent", instructions: "x" }, /internal agent/],
            [{ name: "no-instructions" }, /required/],
            [{ name: "ghost-tool", instructions: "x", tools: ["no_such_tool"] }, /Unknown tool/],
            [{ name: "hot-agent", instructions: "x", temperature: 3 }, /between 0 and 2/],
            [{ name: "long-agent", instructions: "x", maxTurns: 0 }, /whole number/],
            [{ name: "number-model", instructions: "x", model: 42 }, /string/],
            [{ name: "reviewer", instructions: "x" }, /already exists/]
        ];

        for (const [body, pattern] of cases) {
            const response = await api("POST", "/api/projects/prj-a/agents", body, SCOPED);
            assert.strictEqual(response.status, 400, JSON.stringify(body));
            const errors = Object.values(response.body.errors).join(" ");
            assert.match(errors, pattern, JSON.stringify(response.body.errors));
        }

        assert.deepStrictEqual(fs.readdirSync(dir).sort(), before, "no file was written");
    });

    await test("project writes are scoped to the token's own project (D9)", async () => {

        const other = await api("POST", "/api/projects/prj-b/agents", {
            name: "sneaky",
            instructions: "not yours"
        }, SCOPED);
        assert.strictEqual(other.status, 403);

        const own = await api("POST", "/api/projects/prj-a/agents", {
            name: "scoped-agent",
            instructions: "written by the scoped token"
        }, SCOPED);
        assert.strictEqual(own.status, 201);

        const cleaned = await api("DELETE", "/api/projects/prj-a/agents/scoped-agent", undefined, SCOPED);
        assert.strictEqual(cleaned.status, 200);

        const noProject = await api("POST", "/api/projects/nope/agents", {
            name: "ghost",
            instructions: "x"
        });
        assert.strictEqual(noProject.status, 404);
    });

    await test("the agents routes answer before the projects catch-all (item 42)", async () => {

        /* if projects ran first this would be 404 "not found" from the
           catch-all, because no project sub-route knows /agents */
        const created = await api("POST", "/api/projects/prj-a/agents", {
            name: "order-probe",
            instructions: "proves the order"
        });
        assert.strictEqual(created.status, 201);

        const cleaned = await api("DELETE", "/api/projects/prj-a/agents/order-probe");
        assert.strictEqual(cleaned.status, 200);

        const get = await api("GET", "/api/projects/prj-a/agents");
        assert.strictEqual(get.status, 200);
        assert.strictEqual(get.body.project_id, "prj-a");
        assert.ok(!get.body.agents.some(agent => agent.name === "order-probe"));

        assert.ok(
            fs.readFileSync(agentsJson).equals(bytesBefore),
            "agents.json is still byte-identical after every write"
        );
    });

    await web.close();
    for (const socket of sockets) socket.destroy();

    removeTempDirs([WORKSPACE, ROOT_A, ROOT_B, DATA_HOME]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} agents API checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
