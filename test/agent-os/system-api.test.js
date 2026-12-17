"use strict";

const assert = require("assert/strict");
const { bootApp } = require("../../ci/visual/harness");
const token = "safe-os-system-admin-fixture";
const scoped = "safe-os-system-project-fixture";

async function main() {
    process.env.MAX_ITERATIONS = "59";
    delete process.env.RUN_HISTORY_LIMIT;
    process.env.AGENT_OS_ENABLE_NOTES = "0";
    const privateCatalog = require("node:path").resolve("fixture-private-os-catalog");
    process.env.AGENT_OS_DECLARATIVE_CATALOG = privateCatalog;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-fixture"], permissions: ["project:read"] } });
    const app = await bootApp(token);
    try {
        const endpoint = `${app.base}/api/agent-os/v1/system`;
        const auth = { authorization: `Bearer ${token}` };
        assert.equal((await fetch(endpoint)).status, 401);
        const refusedScope = await fetch(endpoint, { headers: { authorization: `Bearer ${scoped}` } });
        assert.equal(refusedScope.status, 403);
        assert.deepEqual(await refusedScope.json(), { schemaVersion: 1, code: "OS_SYSTEM_FORBIDDEN", error: "An admin console session is required." });
        const response = await fetch(`${endpoint}?key=AGENT_API_KEY`, { headers: auth });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const initial = await response.json();
        assert.deepEqual(Object.keys(initial), ["schemaVersion", "settings", "core"]);
        assert.equal(initial.schemaVersion, 1);
        assert.deepEqual(initial.settings.map(({ key }) => key), ["MAX_ITERATIONS", "MAX_RUN_MS", "RUN_HISTORY_LIMIT"]);
        assert.deepEqual(initial.settings[0], { key: "MAX_ITERATIONS", value: 59, source: "environment" });
        assert.deepEqual(initial.settings[2], { key: "RUN_HISTORY_LIMIT", value: 100, source: "default" });
        assert.deepEqual(Object.keys(initial.core), ["rssBytes", "heapUsedBytes", "uptimeSeconds"]);
        assert.ok(initial.core.rssBytes > 0 && initial.core.heapUsedBytes > 0 && initial.core.uptimeSeconds >= 0);
        const config = { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ key: "MAX_ITERATIONS", value: 62 }) };
        assert.equal((await fetch(endpoint, config)).status, 405);
        const settingsResponse = await fetch(`${app.base}/api/settings`, { headers: auth });
        assert.equal(settingsResponse.status, 200);
        const surfaced = await settingsResponse.text();
        assert.doesNotMatch(surfaced, /AGENT_OS_|fixture-private-os-catalog/);
        const runtime = require("../../agent/agent");
        for (const key of ["AGENT_OS_DECLARATIVE_CATALOG", "AGENT_OS_ENABLE_NOTES", "AGENT_OS_ENABLE_OWNER_DESKTOP", "AGENT_OS_OBSERVE_PROJECT_ADMISSION"]) {
            const current = runtime.settings.get(key);
            assert.ok(runtime.settings.definitionOf(key).fixed);
            assert.equal(runtime.settings.describe(runtime.settings.definitionOf(key)).value, null);
            assert.equal(Object.hasOwn(runtime.settings.snapshot(), key), false);
            for (const update of [{ key, value: "1" }, { key, reset: true }]) {
                const refused = await fetch(`${app.base}/api/settings`, { ...config, body: JSON.stringify(update) });
                assert.equal(refused.status, 400);
                assert.match((await refused.json()).error, /fixed/);
                assert.equal(runtime.settings.get(key), current);
            }
        }
        assert.equal((await fetch(`${app.base}/api/settings`, config)).status, 200);
        const updated = await (await fetch(endpoint, { headers: auth })).json();
        assert.deepEqual(updated.settings[0], { key: "MAX_ITERATIONS", value: 62, source: "override" });
        assert.equal((await fetch(`${app.base}/api/settings`, { ...config, body: JSON.stringify({ key: "MAX_ITERATIONS", reset: true }) })).status, 200);
        const reset = await (await fetch(endpoint, { headers: auth })).json();
        assert.deepEqual(reset.settings[0], initial.settings[0]);
        console.log("1/1 passed");
    } finally {
        await app.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
