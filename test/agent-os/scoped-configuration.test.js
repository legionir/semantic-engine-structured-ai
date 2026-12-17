"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawnSync } = require("node:child_process");
const { waitFor } = require("../helpers/wait-for");
const { removeTempDirs } = require("../helpers/cleanup");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent os configuration café-"));
const base = path.resolve(__dirname, "../..");
const root = label => path.join(home, label);
const fixtureCredential = "private-configuration-canary-fixture";
const dataHome = root("service-state");
const globalFile = path.join(dataHome, "settings-overrides.json");
const workspace = root("boot");
const alpha = root("alpha");
const beta = root("beta");
const noOverride = root("empty");
for (const directory of [workspace, alpha, beta, noOverride]) fs.mkdirSync(directory, { recursive: true });
Object.assign(process.env, { AGENT_ENV_FILE: "none", WORKSPACE_ROOT: workspace, STRUCTURED_AI_DATA_HOME: dataHome,
    STRUCTURED_AI_TRUST_FILE: root("trusted.json"), AGENT_API_KEY: fixtureCredential, AGENT_VERBOSE: "0", MAX_EMPTY_FINAL_NUDGES: "0",
    AGENT_APPROVAL: "deny", LOG_FILE_ENABLED: "1", AGENT_PRINT_FINAL: "0", HOOKS_ENABLED: "0", MCP_ENABLED: "0", ENDPOINT_MAIN_MODEL: "fixture-local-config", PROJECT_FILE_ENABLED: "1" });
delete process.env.MAX_ITERATIONS;
delete process.env.KEEP_RECENT_EXCHANGES;
delete process.env.AGENT_TEMPERATURE;

const settings = require("../../agent/config");
const projects = require("../../agent/projects");
const profiles = require("../../agent/projects/WorkspaceProfile");
const { runWithProject } = require("../../agent/runtime/ProjectOverride");
const { applyEnvironment } = require("../../agent/cli/CliOptions").createCliOptions({ fs, path, repoRoot: base, fail: message => { throw new Error(message); } });
const ids = { alpha: "prj-config-alpha", beta: "prj-config-beta", empty: "prj-config-empty" };
const result = [];
let runtime;

function write(file, profile) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: "1", settings: profile }));
}
const floor = directory => path.join(directory, ".agent", "project.json");
const cap = id => profiles.overlayFor(id).centralFile;
const globalBytes = () => fs.readFileSync(globalFile, "utf8");
const readSettings = file => JSON.parse(fs.readFileSync(file, "utf8")).settings;
const look = (report, key) => report.settings.find(row => row.key === key);

function diagnostic(args = [], env = {}) {
    return spawnSync(process.execPath, [path.join(base, "bin/agent-os-config.js"), ...args], {
        env: { ...process.env, ...env }, cwd: workspace, encoding: "utf8", timeout: 10000
    });
}

function rows(args, env) {
    const child = diagnostic(args, env);
    assert.equal(child.status, 0, child.stderr || String(child.error));
    assert.equal(child.stderr, "");
    assert.doesNotMatch(child.stdout, /AGENT_API_KEY|AGENT_APPROVAL|AGENT_PROXY_URL|CONSOLE_PASSWORD|canary-fixture/);
    return JSON.parse(child.stdout);
}

async function check(name, fn) {
    try {
        await fn();
        result.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        result.push(false);
        console.error(`  FAIL ${name}\n${error.stack}`);
    }
}

async function main() {
    for (const [id, dir] of [[ids.alpha, alpha], [ids.beta, beta], [ids.empty, noOverride]]) {
        projects.registry().register({ id, name: id, rootPath: dir });
    }
    write(floor(workspace), { MAX_ITERATIONS: "66" });
    write(floor(alpha), { MAX_ITERATIONS: "21", AGENT_TEMPERATURE: "0.6", KEEP_RECENT_EXCHANGES: "2" });
    write(cap(ids.alpha), { MAX_ITERATIONS: "24", AGENT_VERBOSE: "0" });
    write(floor(beta), { MAX_ITERATIONS: "29", AGENT_TEMPERATURE: "0.8", AGENT_VERBOSE: true });

    await check("source matrix: default, environment, Global, project floor and cap, and temporary Session", () => {
        const row = (args, env) => look(rows(args, env), "MAX_ITERATIONS");
        const expected = (value, source, layer) => ({ key: "MAX_ITERATIONS", value, source, layer });
        assert.deepEqual(row(), expected(50, "default", "system"));
        assert.deepEqual(row([], { MAX_ITERATIONS: "43" }), expected(43, "environment", "global"));
        settings.set("MAX_ITERATIONS", 52);
        const before = globalBytes();
        assert.deepEqual(row([], { MAX_ITERATIONS: "43" }), expected(52, "override", "global"));
        assert.deepEqual(row(["--project", ids.alpha]), expected(24, "project", "project"));
        assert.deepEqual(row(["--project", ids.beta]), expected(29, "project", "project"));
        assert.deepEqual(row(["--project", ids.empty]), expected(52, "override", "global"));
        assert.deepEqual(row(["--project", ids.alpha, "--iterations", "31"]), expected(31, "session", "session"));
        assert.deepEqual(look(rows(["--project", ids.beta, "--verbose", "false"]), "AGENT_VERBOSE"),
            { key: "AGENT_VERBOSE", value: false, source: "session", layer: "session" });
        assert.equal(globalBytes(), before);
        assert.equal(fs.existsSync(cap(ids.empty)), false, "diagnostics are read-only");
    });

    await check("legacy open reads Project without rewriting Global and cannot leave A values in B", () => {
        const before = globalBytes();
        assert.ok(profiles.openProject(ids.alpha).applied.includes("MAX_ITERATIONS"));
        assert.equal(settings.get("MAX_ITERATIONS"), 24);
        assert.equal(settings.sourceOf("MAX_ITERATIONS"), "project");
        assert.equal(settings.get("KEEP_RECENT_EXCHANGES"), 2);
        const global = settings.describe(settings.definitionOf("MAX_ITERATIONS"));
        assert.equal(global.value, 52);
        assert.equal(global.source, "override");
        profiles.openProject(ids.beta);
        assert.equal(settings.get("MAX_ITERATIONS"), 29);
        assert.notEqual(settings.get("KEEP_RECENT_EXCHANGES"), 2);
        assert.equal(globalBytes(), before);
        assert.equal(look(rows(), "MAX_ITERATIONS").value, 52, "another process sees unchanged Global");
    });

    await check("live Global-to-opened-project compatibility is scoped to the original debounce target", async () => {
        profiles.openProject(ids.alpha);
        settings.set("KEEP_RECENT_EXCHANGES", 5);
        assert.equal(settings.get("KEEP_RECENT_EXCHANGES"), 5, "existing Global edit is immediately visible to old entry point");
        profiles.openProject(ids.beta);
        await waitFor(() => readSettings(cap(ids.alpha)).KEEP_RECENT_EXCHANGES === 5, { label: "legacy mirror after a project switch" });
        assert.equal(readSettings(cap(ids.beta)).KEEP_RECENT_EXCHANGES, undefined);
        profiles.openProject(ids.alpha);
        assert.equal(settings.get("KEEP_RECENT_EXCHANGES"), 5);
        assert.equal(settings.sourceOf("KEEP_RECENT_EXCHANGES"), "project");
    });

    await check("actual CLI tuning flags do not enter the environment or either persistent layer", () => {
        const before = globalBytes();
        const input = applyEnvironment({ project: ids.alpha, quiet: true, maxIterations: 37, temperature: 0 });
        assert.equal(process.env.MAX_ITERATIONS, undefined);
        const installed = settings.useInvocation(input);
        try {
            assert.ok(installed.includes("AGENT_TEMPERATURE"));
            assert.equal(settings.get("AGENT_TEMPERATURE"), 0);
            assert.equal(settings.get("MAX_ITERATIONS"), 37);
            assert.equal(settings.sourceOf("MAX_ITERATIONS"), "session");
            assert.equal(settings.all().find(row => row.key === "MAX_ITERATIONS").value, 52);
            assert.equal(globalBytes(), before);
            assert.equal(readSettings(cap(ids.alpha)).MAX_ITERATIONS, "24");
        } finally { settings.useInvocation({}); process.env.WORKSPACE_ROOT = workspace; }
    });

    await check("locked and secret keys, wrong IDs and invalid values do not leak through diagnostics", () => {
        const own = floor(noOverride);
        write(own, { MAX_ITERATIONS: fixtureCredential, AGENT_API_KEY: fixtureCredential, AGENT_APPROVAL: "auto",
            AGENT_PROXY_URL: `http://fixture-user:${fixtureCredential}@127.0.0.1:9`, ALLOW_SYSTEM_WORKSPACE: true,
            CONSOLE_TERMINAL_ENABLED: true, GIT_ALLOW_FORCE_PUSH: true, LOG_FILE_ENABLED: false, AGENT_OS_ENABLE_NOTES: "1" });
        const before = globalBytes();
        const opened = profiles.openProject(ids.empty);
        assert.equal(settings.get("AGENT_APPROVAL"), "deny");
        assert.equal(settings.get("ALLOW_SYSTEM_WORKSPACE"), false);
        assert.equal(settings.get("GIT_ALLOW_FORCE_PUSH"), false);
        assert.equal(settings.get("LOG_FILE_ENABLED"), true);
        assert.ok(opened.blocked.some(item => item.key === "AGENT_API_KEY"));
        assert.doesNotMatch(JSON.stringify([opened.skipped, opened.blocked]), /canary-fixture/);
        assert.deepEqual(settings.useInvocation({ AGENT_API_KEY: fixtureCredential, AGENT_APPROVAL: "auto", PROCESS_SANDBOX_MODE: "none" }), []);
        assert.equal(look(rows(["--project", ids.empty]), "MAX_ITERATIONS").value, 52);
        const invalid = rows([], { AGENT_TEMPERATURE: fixtureCredential });
        assert.deepEqual(look(invalid, "AGENT_TEMPERATURE"), { key: "AGENT_TEMPERATURE", invalid: true });
        for (const args of [["--project", `prj-${fixtureCredential}`], ["--iterations", fixtureCredential], ["--secret", fixtureCredential], ["--project", "constructor"]]) {
            const refused = diagnostic(args);
            assert.ok(refused.status > 0);
            assert.equal(refused.stdout, "");
            assert.doesNotMatch(refused.stderr, /canary-fixture/);
        }
        const cli = spawnSync(process.execPath, [path.join(base, "bin/agent.js"), "--project", ids.empty,
            "--list-tools", "--quiet", "--max-iterations", "48"], { env: process.env, cwd: workspace, encoding: "utf8", timeout: 10000 });
        assert.equal(cli.status, 0, cli.stderr);
        assert.doesNotMatch(cli.stdout + cli.stderr, /canary-fixture/);
        assert.equal(globalBytes(), before);
        assert.notEqual(readSettings(cap(ids.empty)).MAX_ITERATIONS, 48, "actual CLI session flag did not reach the project file");
    });

    await check("parallel live project runs and a nested context see only their own tunings", async () => {
        profiles.openProject(ids.empty);
        const a = projects.createProjectContext(projects.registry().get(ids.alpha));
        const b = projects.createProjectContext(projects.registry().get(ids.beta));
        await runWithProject(a, async () => {
            assert.equal(settings.get("MAX_ITERATIONS"), 24);
            await runWithProject(b, async () => { await Promise.resolve(); assert.equal(settings.get("MAX_ITERATIONS"), 29); });
            assert.equal(settings.get("MAX_ITERATIONS"), 24);
        });
        const seen = new Map();
        const stub = http.createServer(async (request, response) => {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks));
            const joined = JSON.stringify(body.messages);
            const id = joined.includes("fixture-configuration-alpha-run") ? "alpha" : "beta";
            seen.set(id, body.temperature);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({ version: "1.0",
                action: "final", tool_calls: null, delegations: null, response: { type: "text", content: "mock fixture complete" }, data: null, error: null }) } }] }));
        });
        stub.listen(0, "127.0.0.1");
        await once(stub, "listening");
        process.env.AGENT_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
        runtime = require("../../agent/agent");
        try {
            await Promise.all([runtime.runAgent({ task: "fixture-configuration-alpha-run", projectId: ids.alpha }),
                runtime.runAgent({ task: "fixture-configuration-beta-run", projectId: ids.beta })]);
            assert.deepEqual(seen, new Map([["alpha", 0.6], ["beta", 0.8]]));
            assert.equal(settings.get("MAX_ITERATIONS"), 52);
            assert.equal(settings.get("AGENT_TEMPERATURE"), 0.2);
        } finally {
            stub.closeAllConnections();
            await new Promise(resolve => stub.close(resolve));
            await runtime.application.lifecycle.shutdown({ tools: require("../../agent/tools"), eventstore: runtime.eventstore });
        }
    });

    console.log(`${result.filter(Boolean).length}/${result.length} passed`);
    process.exitCode = result.every(Boolean) ? 0 : 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => removeTempDirs(runtime, home));
