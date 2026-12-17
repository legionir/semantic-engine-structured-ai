"use strict";

/*
|--------------------------------------------------------------------------
| MCP completion routes over real HTTP (roadmap P4-05 … P4-12)
|--------------------------------------------------------------------------
|
| A live console with the mock MCP server (test/helpers/mock-mcp-server.js),
| an OAuth-protected remote (test/helpers/mock-oauth-mcp.js) and a mock
| MCP registry:
|
|   import preview → 409 on a conflict → import with a rename
|   per-tool switch from the console; refused for a scoped token
|   resources, prompts (rendered as a command), elicitation answers
|   OAuth sign-in end to end through /api/mcp/oauth/callback, which is
|   reached without the console token (its state is the credential)
|   registry search, the trust confirmation, and a restricted add
|   /mcp: bearer only, foreign origins refused, project-token scoping
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-completion-routes-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-completion-routes-data-"));
const ROOT_A = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-completion-prj-a-"));
const ROOT_B = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-completion-prj-b-"));
const SCOPED = "scoped-token-mcp-completion";
const READER = "reader-token-mcp-completion";

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.STRUCTURED_AI_TRUST_FILE = path.join(DATA_HOME, "trusted-workspaces.json");
process.env.AGENT_APPROVAL = "auto";
/* the workspace-tools check runs a command; the harness has no OS sandbox */
process.env.PROCESS_SANDBOX_MODE = "test";
/* The registry install path reloads discovery and may probe its npx target.
   This fake package must never be fetched or executed from the npm registry
   or a previous user's cache. The test checks the saved definition even
   when the intentionally absent package cannot start. */
process.env.npm_config_offline = "true";
process.env.npm_config_cache = path.join(DATA_HOME, "empty-npm-cache");
process.env.CHILD_ENV_PASSTHROUGH = "npm_config_offline,npm_config_cache";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({
    [SCOPED]: { allowedProjects: ["prj-a"], permissions: ["project:read", "project:write"] },
    [READER]: { allowedProjects: ["prj-a"], permissions: ["project:read"] }
});

const REPO = path.resolve(__dirname, "..", "..");
const MOCK = path.join(REPO, "test", "helpers", "mock-mcp-server.js");
const { startOAuthMcp } = require(path.join(REPO, "test", "helpers", "mock-oauth-mcp"));

const results = [];
const closers = [];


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


async function waitFor(check, ms = 5000, label = "condition") {

    const started = Date.now();

    while (Date.now() - started < ms) {
        const value = await check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
    }

    throw new Error(`timed out waiting for ${label}`);
}


/* a registry that knows one server, by the generic registry API */
function startRegistry() {

    const record = {
        server: {
            name: "io.github.tester/mockserver",
            description: "The mock server, published",
            version: "2.0.0",
            packages: [{
                registryType: "npm",
                identifier: "@tester/mockserver",
                version: "2.0.0",
                transport: { type: "stdio" },
                environmentVariables: [{ name: "MOCK_API_KEY", isRequired: true, isSecret: true, description: "API key" }]
            }]
        },
        _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true, publishedAt: "2026-10-01T00:00:00Z" } }
    };

    const server = http.createServer((req, res) => {

        const url = new URL(req.url, "http://registry.test");
        const send = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };

        if (url.pathname === "/v0.1/servers") {
            const search = url.searchParams.get("search") || "";
            return send(200, { servers: record.server.name.includes(search) ? [record] : [], metadata: { count: 1 } });
        }

        if (url.pathname === `/v0.1/servers/${encodeURIComponent(record.server.name)}/versions/latest`) {
            return send(200, record);
        }

        send(404, { title: "Not Found", detail: "Server not found" });
    });

    return new Promise(resolve => server.listen(0, "127.0.0.1", () => {
        closers.push(() => new Promise(done => server.close(() => done())));
        resolve(`http://127.0.0.1:${server.address().port}`);
    }));
}


async function main() {

    const registryUrl = await startRegistry();
    process.env.MCP_REGISTRY_URL = registryUrl;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));

    runtime.projects.registry().register({ id: "prj-a", name: "Alpha", rootPath: ROOT_A });
    runtime.projects.registry().register({ id: "prj-b", name: "Beta", rootPath: ROOT_B });

    const server = createServer(runtime, { apiRateLimit: 1000 });
    const address = await server.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const call = async (method, url, body, { token = server.token, headers = {} } = {}) => {
        const response = await fetch(`${baseUrl}${url}`, {
            method,
            headers: {
                ...(body ? { "content-type": "application/json" } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...headers
            },
            body: body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        return { status: response.status, body: parsed, headers: response.headers };
    };

    const mockText = JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [MOCK] } } });

    await test("P4-05 import: preview, then merge into the user config", async () => {

        const preview = await call("POST", "/api/mcp/import/preview", { text: mockText });
        assert.strictEqual(preview.status, 200, JSON.stringify(preview.body));
        assert.strictEqual(preview.body.entries[0].status, "new");

        const imported = await call("POST", "/api/mcp/import", { text: mockText, target: "user" });
        assert.strictEqual(imported.status, 200, JSON.stringify(imported.body));
        assert.deepStrictEqual(imported.body.added, ["mock"]);

        const listed = await call("GET", "/api/mcp");
        assert.ok(JSON.stringify(listed.body).includes("\"mock\""));
    });

    await test("P4-05 import: a duplicate is a 409 until it is skipped, replaced or renamed", async () => {

        const changed = JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [MOCK, "--variant"] } } });

        const preview = await call("POST", "/api/mcp/import/preview", { text: changed });
        assert.strictEqual(preview.body.entries[0].status, "conflict");

        const refused = await call("POST", "/api/mcp/import", { text: changed, target: "user" });
        assert.strictEqual(refused.status, 409, JSON.stringify(refused.body));
        assert.ok(refused.body.conflicts.length === 1);

        const renamed = await call("POST", "/api/mcp/import", { text: changed, target: "user", resolutions: { mock: "rename:mock2" } });
        assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
        assert.deepStrictEqual(renamed.body.added, ["mock2"]);

        const broken = await call("POST", "/api/mcp/import/preview", { text: "{ \"mcpServers\": " });
        assert.strictEqual(broken.status, 400);
        assert.ok(broken.body.error.length > 10);

        const scoped = await call("POST", "/api/mcp/import/preview", { text: mockText }, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);
    });

    await test("P4-07 a tool switched off in the console disappears from the server's tool list", async () => {

        const off = await call("PATCH", "/api/mcp/mock/controls", { tool: "write_note", enabled: false });
        assert.strictEqual(off.status, 200, JSON.stringify(off.body));
        assert.deepStrictEqual(off.body.overrides.disabled_tools, ["write_note"]);

        const status = await waitFor(async () => {
            const listed = await call("GET", "/api/mcp");
            const mock = (listed.body.servers || []).find(item => item.name === "mock");
            return mock && Array.isArray(mock.tools) && mock.tools.length ? mock : null;
        }, 8000, "the mock server's tools");

        const writeNote = status.tools.find(tool => tool.name === "write_note");
        assert.ok(!writeNote || writeNote.enabled === false, JSON.stringify(status.tools));

        const approval = await call("PATCH", "/api/mcp/mock/controls", { approval: { read: "never", write: "always" } });
        assert.strictEqual(approval.status, 200, JSON.stringify(approval.body));
        assert.deepStrictEqual(approval.body.overrides.approval, { read: "never", write: "always" });

        const unknown = await call("PATCH", "/api/mcp/ghost/controls", { tool: "x", enabled: false });
        assert.strictEqual(unknown.status, 404);

        const scoped = await call("PATCH", "/api/mcp/mock/controls", { tool: "echo", enabled: false }, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);

        await call("PATCH", "/api/mcp/mock/controls", { tool: "write_note", enabled: true, approval: null });
    });

    await test("P4-10 resources and prompts from the console; a prompt renders as command text", async () => {

        const resources = await call("GET", "/api/mcp/mock/resources");
        assert.strictEqual(resources.status, 200, JSON.stringify(resources.body));
        assert.strictEqual(resources.body.resources[0].uri, "note://welcome");
        assert.strictEqual(resources.body.templates[0].uriTemplate, "note://{id}");

        const read = await call("GET", `/api/mcp/mock/resources?uri=${encodeURIComponent("note://welcome")}`);
        assert.strictEqual(read.body.contents[0].text, "contents of note://welcome");

        const prompts = await call("GET", "/api/mcp/mock/prompts");
        assert.strictEqual(prompts.body.prompts[0].name, "review_code");

        const index = await call("GET", "/api/mcp/prompts");
        assert.strictEqual(index.status, 200, JSON.stringify(index.body));
        assert.ok(index.body.prompts.some(prompt => prompt.server === "mock" && prompt.name === "review_code" && prompt.arguments[0].name === "language"), JSON.stringify(index.body));

        const rendered = await call("POST", "/api/mcp/mock/prompts/review_code", { arguments: { language: "rust" } });
        assert.strictEqual(rendered.status, 200, JSON.stringify(rendered.body));
        assert.strictEqual(rendered.body.text, "Review this rust code carefully.");

        const scoped = await call("GET", "/api/mcp/mock/resources", null, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);
    });

    await test("P4-10 a server's question waits in the console and is answered there", async () => {

        const manager = require(path.join(REPO, "agent", "tools")).mcp._manager;
        const asked = manager.call("mock", "ask_user", {}, { agent: "web_console" });

        const pending = await waitFor(async () => {
            const listed = await call("GET", "/api/mcp/elicitations");
            return listed.body.elicitations.length ? listed.body.elicitations[0] : null;
        }, 5000, "a pending question");

        assert.strictEqual(pending.message, "What is your name?");

        const invalid = await call("POST", `/api/mcp/elicitations/${pending.id}`, { action: "accept", content: {} });
        assert.strictEqual(invalid.status, 400);

        const answered = await call("POST", `/api/mcp/elicitations/${pending.id}`, { action: "accept", content: { name: "Reza" } });
        assert.strictEqual(answered.status, 200, JSON.stringify(answered.body));
        assert.match(JSON.stringify(await asked), /hello Reza/);

        const gone = await call("POST", `/api/mcp/elicitations/${pending.id}`, { action: "decline" });
        assert.strictEqual(gone.status, 404);
    });

    await test("P4-08 OAuth sign-in end to end; the callback needs no console token", async () => {

        const remote = await startOAuthMcp();
        closers.push(() => remote.close());

        const imported = await call("POST", "/api/mcp/import", {
            text: JSON.stringify({ mcpServers: { secured: { type: "http", url: remote.url, oauth: true } } }),
            target: "user"
        });
        assert.strictEqual(imported.status, 200, JSON.stringify(imported.body));

        const forged = await fetch(`${baseUrl}/api/mcp/oauth/callback?state=forged&code=x`);
        assert.strictEqual(forged.status, 400, "reached without a token, refused by state");
        assert.match(await forged.text(), /unknown or has expired/);

        const started = await call("POST", "/api/mcp/secured/oauth/start", {});
        assert.strictEqual(started.status, 200, JSON.stringify(started.body));
        assert.strictEqual(started.body.redirect_uri, `${baseUrl}/api/mcp/oauth/callback`);
        assert.strictEqual(started.body.state, undefined, "the state is not handed to the page");

        const provider = await fetch(started.body.authorization_url, { redirect: "manual" });
        const callback = await fetch(provider.headers.get("location"));
        const page = await callback.text();

        assert.strictEqual(callback.status, 200, page);
        assert.match(page, /Signed in/);
        assert.ok(!/access_token|Bearer/.test(page));

        const manager = require(path.join(REPO, "agent", "tools")).mcp._manager;
        assert.match(JSON.stringify(await manager.call("secured", "whoami", {}, { agent: "web_console" })), /signed-in user/);

        const listed = await call("GET", "/api/mcp");
        const secured = listed.body.servers.find(item => item.name === "secured");
        assert.strictEqual(secured.oauth.signed_in, true);

        const out = await call("POST", "/api/mcp/secured/oauth/signout", {});
        assert.strictEqual(out.status, 200);
    });

    await test("P4-12 registry search shows the trust warning; adding needs a confirmation and stays restricted", async () => {

        const short = await call("GET", "/api/mcp/registry?q=ab");
        assert.strictEqual(short.status, 400);

        const found = await call("GET", "/api/mcp/registry?q=mockserver");
        assert.strictEqual(found.status, 200, JSON.stringify(found.body));
        assert.strictEqual(found.body.servers[0].name, "io.github.tester/mockserver");
        assert.match(found.body.warning, /does not review/);

        const unconfirmed = await call("POST", "/api/mcp/registry/add", { name: "io.github.tester/mockserver" });
        assert.strictEqual(unconfirmed.status, 428);
        assert.match(unconfirmed.body.warning, /does not review/);

        const incomplete = await call("POST", "/api/mcp/registry/add", { name: "io.github.tester/mockserver", acknowledge_untrusted: true });
        assert.strictEqual(incomplete.status, 400);
        assert.deepStrictEqual(incomplete.body.missing.map(input => input.name), ["MOCK_API_KEY"]);

        const added = await call("POST", "/api/mcp/registry/add", {
            name: "io.github.tester/mockserver",
            acknowledge_untrusted: true,
            inputs: { MOCK_API_KEY: "sk-registry-secret-123" }
        });
        assert.strictEqual(added.status, 200, JSON.stringify(added.body));
        assert.strictEqual(added.body.server, "mockserver");
        assert.ok(!JSON.stringify(added.body).includes("sk-registry-secret-123"), "the secret never comes back");

        const saved = JSON.parse(fs.readFileSync(path.join(DATA_HOME, "mcp.json"), "utf8")).mcpServers.mockserver;
        assert.strictEqual(saved.trust, "restricted");
        assert.deepStrictEqual(saved.args, ["-y", "@tester/mockserver@2.0.0"]);
        assert.match(saved.env.MOCK_API_KEY, /^\$\{secret:[A-Z0-9_]+\}$/);
        assert.ok(!fs.readFileSync(path.join(DATA_HOME, "mcp.json"), "utf8").includes("sk-registry-secret-123"));

        const again = await call("POST", "/api/mcp/registry/add", { name: "io.github.tester/mockserver", acknowledge_untrusted: true, inputs: { MOCK_API_KEY: "x" } });
        assert.strictEqual(again.status, 409);

        const scoped = await call("GET", "/api/mcp/registry?q=mockserver", null, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);
    });

    await test("P4-11 /mcp: bearer only, foreign origins refused, a project token sees its own project", async () => {

        const rpc = (message, options = {}) => call("POST", "/mcp", message, options);

        const anonymous = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { token: null });
        assert.strictEqual(anonymous.status, 401);
        assert.match(anonymous.headers.get("www-authenticate") || "", /Bearer/);

        const foreign = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { headers: { origin: "https://evil.example" } });
        assert.strictEqual(foreign.status, 403);

        /* X-Forwarded-Host only counts from a TRUSTED_PROXIES address; this
           test server trusts none, so a forged one changes nothing */
        const forged = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { headers: { origin: "https://evil.example", "x-forwarded-host": "evil.example" } });
        assert.strictEqual(forged.status, 403, "a forged X-Forwarded-Host does not pass the origin check");

        const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
        assert.strictEqual(init.status, 200, JSON.stringify(init.body));
        assert.strictEqual(init.body.result.serverInfo.name, "structured-ai");
        assert.ok(init.headers.get("mcp-session-id"));

        const note = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
        assert.strictEqual(note.status, 202);

        const all = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_projects", arguments: {} } });
        const allIds = JSON.parse(all.body.result.content[0].text).projects.map(project => project.id);
        assert.ok(allIds.includes("prj-a") && allIds.includes("prj-b"), allIds.join(","));

        const scopedList = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_projects", arguments: {} } }, { token: SCOPED });
        assert.deepStrictEqual(JSON.parse(scopedList.body.result.content[0].text).projects.map(project => project.id), ["prj-a"]);

        const forbidden = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "task_status", arguments: { project: "prj-b" } } }, { token: SCOPED });
        assert.strictEqual(forbidden.body.result.isError, true, JSON.stringify(forbidden.body));

        const own = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "task_status", arguments: { project: "Alpha" } } }, { token: SCOPED });
        assert.ok(!own.body.result.isError, JSON.stringify(own.body));
        assert.match(own.body.result.content[0].text, /idle/);

        const stream = await call("GET", "/mcp");
        assert.strictEqual(stream.status, 405);
    });

    await test("/mcp workspace tools: an external agent reads, writes and runs commands in a project, within its token", async () => {

        let id = 100;
        const rpc = (message, options = {}) => call("POST", "/mcp", { jsonrpc: "2.0", id: ++id, ...message }, options);
        const names = async token => (await rpc({ method: "tools/list" }, { token })).body.result.tools.map(tool => tool.name);
        const tool = async (name, args, token) => {
            const answer = (await rpc({ method: "tools/call", params: { name, arguments: args } }, { token })).body.result;
            return { error: answer.isError === true, value: JSON.parse(answer.content[0].text) };
        };

        /* what each token is offered: commands only to the admin token */
        const admin = await names();
        for (const name of ["fs_read", "fs_write", "fs_edit", "search_start", "git_status", "terminal_exec", "process_start"]) {
            assert.ok(admin.includes(name), `${name} offered to the admin token`);
        }
        const described = (await rpc({ method: "tools/list" })).body.result.tools.find(item => item.name === "fs_read");
        assert.ok(described.inputSchema.properties.project && described.inputSchema.properties.path, "the registry schema plus project");
        assert.strictEqual(described.annotations.readOnlyHint, true);

        const scopedNames = await names(SCOPED);
        assert.ok(scopedNames.includes("fs_write") && !scopedNames.includes("terminal_exec"), scopedNames.join(","));
        const readerNames = await names(READER);
        assert.ok(readerNames.includes("fs_read") && !readerNames.includes("fs_write"), readerNames.join(","));

        const pathToWrite = "notes/from-agent.txt";
        const blockedWrite = await tool("fs_write", { project: "Alpha", path: pathToWrite, content: "held until explicitly allowed" });
        assert.strictEqual(blockedWrite.value.status, 403);
        assert.match(blockedWrite.value.error, /approval required/);
        assert.ok(!fs.existsSync(path.join(ROOT_A, pathToWrite)), "default refusal leaves the file absent");

        // Change only this isolated test instance's policy, limited to the
        // two benign fixture inputs. This is not an approval-mode override.
        const benignCommand = 'node -e "process.stdout.write(process.cwd())"';
        const basePolicy = runtime.policyEngine.policy;
        const exact = text => `^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
        runtime.policyEngine.reload({ policy: { ...basePolicy, rules: [
            ...basePolicy.rules,
            { id: "fixture_note", tools: ["fs_write"], action: "allow",
                when: { agents: ["external_mcp"], argument_matches: { path: [exact(pathToWrite)] } } },
            { id: "fixture_cwd", tools: ["terminal_exec"], action: "allow",
                when: { agents: ["external_mcp"], argument_matches: { command: [exact(benignCommand)] } } }
        ] } });
        try {
            /* write, then read back, in a named project */
            const written = await tool("fs_write", { project: "Alpha", path: "notes/from-agent.txt", content: "hello from outside\n", create_parents: true });
            assert.ok(!written.error, JSON.stringify(written.value));
            assert.strictEqual(fs.readFileSync(path.join(ROOT_A, "notes", "from-agent.txt"), "utf8"), "hello from outside\n");
            const read = await tool("fs_read", { project: "prj-a", path: "notes/from-agent.txt" });
            assert.match(JSON.stringify(read.value), /hello from outside/);

            /* a project token: its only project by default, never another one, no shell */
            const own = await tool("fs_read", { path: "notes/from-agent.txt" }, SCOPED);
            assert.ok(!own.error, JSON.stringify(own.value));
            const other = await tool("fs_list", { project: "prj-b", path: "." }, SCOPED);
            assert.ok(other.error, JSON.stringify(other.value));
            const shell = await tool("terminal_exec", { project: "prj-a", command: "node -v" }, SCOPED);
            assert.ok(shell.error && /admin/.test(shell.value.error), JSON.stringify(shell.value));
            const readOnly = await tool("fs_write", { path: "x.txt", content: "x" }, READER);
            assert.ok(readOnly.error && /project:write/.test(readOnly.value.error), JSON.stringify(readOnly.value));
            assert.ok(!fs.existsSync(path.join(ROOT_A, "x.txt")));

            /* the project boundary and the policy's deny rules hold */
            const escape = await tool("fs_read", { project: "prj-a", path: "../outside.txt" });
            assert.ok(escape.error, JSON.stringify(escape.value));
            const gitWrite = await tool("fs_write", { project: "prj-a", path: ".git/config", content: "x" });
            assert.ok(gitWrite.error && /policy/.test(gitWrite.value.error), JSON.stringify(gitWrite.value));

            /* a command runs in the project directory on the server */
            const ran = await tool("terminal_exec", { project: "Beta", command: benignCommand });
            assert.ok(!ran.error, JSON.stringify(ran.value));
            assert.strictEqual(path.basename(ran.value.stdout.trim()).toLowerCase(), path.basename(ROOT_B).toLowerCase());

        } finally {
            runtime.policyEngine.reload({ policy: basePolicy });
        }

        /* the plan: replace it, add a step, change a status, read it back */
        const planned = await tool("plan_set", { project: "prj-a", objective: "Ship it", phases: [{ id: "p1", title: "Build", steps: [{ id: "s1", title: "Write code" }, { id: "s2", title: "Drop me" }] }] });
        assert.ok(!planned.error, JSON.stringify(planned.value));
        const added = await tool("plan_update", { project: "prj-a", add_steps: [{ phase_id: "p1", steps: [{ id: "s3", title: "Test it" }] }], updates: [{ id: "s1", status: "in_progress" }, { id: "s2", status: "skipped" }] });
        assert.ok(!added.error, JSON.stringify(added.value));
        const plan = await tool("plan_get", { project: "prj-a" }, READER);
        const text = JSON.stringify(plan.value);
        assert.ok(text.includes("Test it") && text.includes("in_progress") && text.includes("skipped"), text.slice(0, 600));
        const readerPlan = await tool("plan_set", { project: "prj-a", objective: "x", phases: [] }, READER);
        assert.ok(readerPlan.error, "a read-only token cannot replace the plan");

        /* every call is a line in the console's log */
        const logged = await call("GET", "/api/logs?source=mcp");
        const messages = logged.body.entries.map(entry => entry.message).join("\n");
        assert.match(messages, /external agent: fs_write notes\/from-agent\.txt/);
        assert.match(messages, /refused by policy: fs_write \.git\/config/);

        /* the access level caps the set, and the Connect tab reads it */
        runtime.settings.set("MCP_SERVE_WORKSPACE_TOOLS", "read");
        try {
            const capped = await names();
            assert.ok(capped.includes("fs_read") && !capped.includes("fs_write") && !capped.includes("terminal_exec"), capped.join(","));
            const refused = await tool("fs_write", { project: "prj-a", path: "y.txt", content: "y" });
            assert.ok(refused.error && /not offered/.test(refused.value.error), JSON.stringify(refused.value));
            const status = await call("GET", "/api/mcp");
            assert.strictEqual(status.body.serve.workspace, "read");
            assert.deepStrictEqual(status.body.serve.groups.write, []);
            assert.ok(status.body.serve.groups.read.includes("fs_read"));
        } finally {
            runtime.settings.set("MCP_SERVE_WORKSPACE_TOOLS", "full");
        }
    });

    await test("P4-11 agent mcp-serve: the stdio bridge carries JSON-RPC to /mcp in order", async () => {

        const { PassThrough } = require("stream");
        const { runStdioBridge } = require(path.join(REPO, "agent", "mcp", "McpServerHost"));
        const input = new PassThrough();
        const output = new PassThrough();
        let received = "";
        output.on("data", chunk => { received += chunk; });

        const bridged = runStdioBridge({ url: baseUrl, token: SCOPED, input, output, log: () => {} });

        input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } })}\n`);
        input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
        input.write("not json\n");
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_projects", arguments: {} } })}\n`);
        input.end();
        await bridged;

        const lines = received.trim().split("\n").map(line => JSON.parse(line));
        const answers = lines.filter(line => line.id !== null);

        assert.deepStrictEqual(answers.map(line => line.id), [1, 2], received);
        assert.strictEqual(answers[0].result.serverInfo.name, "structured-ai");
        assert.deepStrictEqual(JSON.parse(answers[1].result.content[0].text).projects.map(project => project.id), ["prj-a"]);
        assert.ok(lines.some(line => line.id === null && line.error.code === -32700), "a bad line is a parse error");

        const refused = new PassThrough();
        const refusedOut = new PassThrough();
        let refusedText = "";
        refusedOut.on("data", chunk => { refusedText += chunk; });
        const bad = runStdioBridge({ url: baseUrl, token: "wrong-token", input: refused, output: refusedOut, log: () => {} });
        refused.end(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })}\n`);
        await bad;
        assert.match(refusedText, /401/);
    });

    await test("P4-06/09/10 agent tools: mcp_search_tools, mcp_resources, mcp_prompts and mcp_build", async () => {

        const tools = require(path.join(REPO, "agent", "tools"));
        const run = (name, args) => tools.executeTool(name, args, { agent: "main" });

        const found = await run("mcp_search_tools", { query: "echo text", server: "mock" });
        assert.strictEqual(found.ok, true, JSON.stringify(found));
        assert.strictEqual(found.tools[0].name, "mcp__mock__echo");
        assert.ok(found.tools[0].input_schema.properties.text);

        const named = await run("mcp_search_tools", { names: ["mcp__mock__slow_count"] });
        assert.deepStrictEqual(named.tools.map(tool => tool.name), ["mcp__mock__slow_count"]);

        const listed = await run("mcp_resources", { server: "mock" });
        assert.ok(JSON.stringify(listed).includes("note://welcome"), JSON.stringify(listed));
        const read = await run("mcp_resources", { server: "mock", uri: "note://x" });
        assert.strictEqual(read.contents[0].text, "contents of note://x");

        const prompts = await run("mcp_prompts", { server: "mock" });
        assert.ok(JSON.stringify(prompts).includes("review_code"));
        const rendered = await run("mcp_prompts", { server: "mock", name: "review_code", arguments: { language: "go" } });
        assert.strictEqual(rendered.messages[0].text, "Review this go code carefully.");

        await assert.rejects(() => run("mcp_resources", { server: "ghost" }), /ghost|unknown|not configured/i);

        const built = await run("mcp_build", {
            action: "create",
            name: "calc",
            language: "node",
            tools: [{ name: "mul", description: "Multiply", input_schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } }, body: "return { product: args.a * args.b };" }]
        });
        assert.strictEqual(built.ok, true, JSON.stringify(built));
        assert.deepStrictEqual(built.tools, ["mcp__calc__mul"]);

        const product = await run("mcp_call", { tool: "mcp__calc__mul", arguments: { a: 6, b: 7 } });
        assert.strictEqual(product.result.product, 42);

        /* the agent edits tools.js, then reloads */
        const toolsFile = path.join(WORKSPACE, ".agent", "mcp-servers", "calc", "tools.js");
        fs.writeFileSync(toolsFile, fs.readFileSync(toolsFile, "utf8").replace("args.a * args.b", "args.a * args.b + 1"));

        /* plan S6: the edited server does not start again without mcp_build reload */
        const manager = require(path.join(REPO, "agent", "tools")).mcp._manager;
        await manager.client("calc").close();
        const unapproved = await run("mcp_call", { tool: "mcp__calc__mul", arguments: { a: 6, b: 7 } }).then(value => JSON.stringify(value), error => error.message);
        assert.match(unapproved, /changed since approval/);

        const reloaded = await run("mcp_build", { action: "reload", name: "calc" });
        assert.strictEqual(reloaded.ok, true, JSON.stringify(reloaded));
        assert.strictEqual((await run("mcp_call", { tool: "mcp__calc__mul", arguments: { a: 6, b: 7 } })).result.product, 43);

        await assert.rejects(() => run("mcp_build", { action: "create", name: "calc", tools: [{ name: "x" }] }), /already exists/);
        await assert.rejects(() => run("mcp_build", { action: "reload", name: "nothing" }), /no server called/);
    });

    await server.close();

    for (const close of closers.reverse()) {
        try { await close(); } catch { /* already closed */ }
    }

    try {
        await require(path.join(REPO, "agent", "tools")).mcp._manager.shutdown();
    } catch { /* nothing running */ }

    removeTempDirs([WORKSPACE, DATA_HOME, ROOT_A, ROOT_B]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} MCP completion route checks passed`);

    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
