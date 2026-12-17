"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp } = require("../../ci/visual/harness");
const admin = "configuration-admin-test-fixture";
const scoped = "configuration-scoped-test-fixture";
const a = "prj-setting-a";
const b = "prj-setting-b";
const canary = "credential-never-in-config-report-fixture";

async function main() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-config-api-"));
    Object.assign(process.env, { STRUCTURED_AI_ROOT: path.join(home, "system"), PROJECTS_ROOT: path.join(home, "projects"),
        MAX_ITERATIONS: "42", AGENT_TEMPERATURE: "0.3", AGENT_API_KEY: canary, PROJECT_FILE_ENABLED: "1",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [a], permissions: ["project:read"] } }) });
    let app, runtime;
    try {
        app = await bootApp(admin);
        runtime = require("../../agent/agent");
        const headers = { authorization: `Bearer ${admin}` };
        const call = (id, token = admin, suffix = "", method = "GET") => fetch(`${app.base}/api/projects/${id}/configuration-summary${suffix}`, {
            method, headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(5000)
        });
        const snapshot = async id => {
            const result = await call(id);
            assert.equal(result.status, 200);
            assert.equal(result.headers.get("cache-control"), "no-store");
            const body = await result.text();
            assert.doesNotMatch(body, /credential-never|AGENT_API_KEY|AGENT_APPROVAL|BASE_URL|CONSOLE_PASSWORD/);
            assert.ok(!body.includes(home));
            const view = JSON.parse(body);
            assert.deepEqual(Object.keys(view).sort(), ["project_id", "schemaVersion", "settings"]);
            assert.equal(view.schemaVersion, 1);
            assert.equal(view.project_id, id);
            assert.deepEqual(view.settings.map(row => row.key), ["AGENT_TEMPERATURE", "AGENT_VERBOSE", "KEEP_RECENT_EXCHANGES", "MAX_ITERATIONS", "MAX_PARALLEL_TOOLS"]);
            return new Map(view.settings.map(row => [row.key, row]));
        };
        const projectFiles = [];
        for (const [index, id] of [a, b].entries()) {
            const created = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
                body: JSON.stringify({ id, name: `Settings ${index}`, folder: `config-${index}`, createIfMissing: true, autoStart: false }) });
            assert.equal(created.status, 201);
            const { project } = await created.json();
            const { dataRoot } = runtime.projects.createProjectContext(project);
            assert.ok(dataRoot.startsWith(home + path.sep));
            const file = path.join(dataRoot, "project.json");
            fs.mkdirSync(dataRoot, { recursive: true });
            const profile = JSON.stringify({ version: "1", settings: { MAX_ITERATIONS: 21 + index, AGENT_API_KEY: `${canary}-${index}`,
                AGENT_APPROVAL: "auto", AGENT_TEMPERATURE: index === 0 ? 0.5 : canary, AGENT_VERBOSE: index === 0 } });
            fs.writeFileSync(file, profile);
            projectFiles.push([file, profile]);
        }
        const before = await fetch(`${app.base}/api/agent-os/v1/system`, { headers });
        assert.equal((await before.json()).settings[0].value, 42);
        assert.equal((await call(a, null)).status, 401);
        for (const id of [a, b]) assert.equal((await call(id, scoped)).status, 403);
        assert.equal((await call("prj-setting-unknown")).status, 404);
        const query = await call(a, admin, `?${new URLSearchParams({ key: canary })}`);
        assert.equal(query.status, 400);
        assert.deepEqual(await query.json(), { schemaVersion: 1, code: "OS_CONFIGURATION_QUERY", error: "This route does not take a query string." });
        const method = await call(a, admin, "", "PUT");
        assert.equal(method.status, 404);
        assert.deepEqual(await method.json(), { error: "not found" });
        const [alpha, beta] = await Promise.all([snapshot(a), snapshot(b)]);
        assert.deepEqual(alpha.get("MAX_ITERATIONS"), { key: "MAX_ITERATIONS", value: 21, source: "project", layer: "project" });
        assert.equal(beta.get("MAX_ITERATIONS").value, 22);
        assert.deepEqual(beta.get("AGENT_TEMPERATURE"), { key: "AGENT_TEMPERATURE", value: 0.3, source: "environment", layer: "global" });
        assert.equal(alpha.get("AGENT_VERBOSE").value, true);
        assert.equal(beta.get("AGENT_VERBOSE").value, false);
        runtime.settings.useInvocation({ MAX_ITERATIONS: 60, AGENT_TEMPERATURE: 0 });
        assert.deepEqual((await snapshot(a)).get("AGENT_TEMPERATURE"), { key: "AGENT_TEMPERATURE", value: 0, source: "session", layer: "session" });
        assert.equal((await snapshot(b)).get("MAX_ITERATIONS").value, 60);
        runtime.settings.useInvocation({});
        process.env.AGENT_TEMPERATURE = canary;
        assert.deepEqual((await snapshot(b)).get("AGENT_TEMPERATURE"), { key: "AGENT_TEMPERATURE", invalid: true });
        const global = await (await fetch(`${app.base}/api/agent-os/v1/system`, { headers })).json();
        assert.deepEqual(global.settings[0], { key: "MAX_ITERATIONS", value: 42, source: "environment" });
        for (const [file, text] of projectFiles) assert.equal(fs.readFileSync(file, "utf8"), text);
        assert.equal(fs.existsSync(path.join(process.env.STRUCTURED_AI_DATA_HOME, "settings-overrides.json")), false);
        console.log("1/1 passed");
    } finally {
        runtime?.settings.useInvocation({});
        if (app) await app.close();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
