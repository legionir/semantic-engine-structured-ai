"use strict";

const assert = require("assert/strict");
const { bootApp } = require("../../ci/visual/harness");
const token = "safe-os-system-admin-fixture";
const scoped = "safe-os-system-project-fixture";

async function main() {
    process.env.MAX_ITERATIONS = "59";
    delete process.env.RUN_HISTORY_LIMIT;
    process.env.AGENT_OS_ENABLE_NOTES = "0";
    delete process.env.AGENT_OS_DECLARATIVE_CATALOG;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-fixture"], permissions: ["project:read"] } });
    const app = await bootApp(token);
    try {
        const endpoint = `${app.base}/api/agent-os/v1/system`;
        const auth = { authorization: `Bearer ${token}` };
        assert.equal((await fetch(endpoint)).status, 401);
        assert.equal((await fetch(endpoint, { headers: { authorization: `Bearer ${scoped}` } })).status, 403);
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
