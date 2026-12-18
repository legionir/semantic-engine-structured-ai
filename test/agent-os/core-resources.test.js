"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const Ajv = require("ajv");
const { heapBudget, sampleCoreResources } = require("../../agent/os/CoreResources");
const { routes } = require("../../agent/os/HttpContract");
const { bootApp } = require("../../ci/visual/harness");

const contract = new Ajv({ strict: true, ownProperties: true });
const schema = routes.coreResources;
const validSample = contract.compile(schema.success);

test("heap budget labels use exact boundaries and a bounded displayed percentage", () => {
    for (const [use, expected, percent] of [[0, "below-watch", 0], [74, "below-watch", 74], [75, "watch", 75],
        [89, "watch", 89], [90, "high", 90], [105, "high", 100]]) {
        assert.deepEqual(heapBudget(use, 100), { usedBytes: use, limitBytes: 100, percentOfLimit: percent, level: expected });
    }
    assert.throws(() => heapBudget(0, 0), /unavailable/);
});

test("real process counters are timestamped under the read-only wire contract", () => {
    const before = Date.now();
    const one = sampleCoreResources();
    const two = sampleCoreResources();
    assert(validSample(one), JSON.stringify(validSample.errors));
    assert(validSample(two), JSON.stringify(validSample.errors));
    assert(one.sampledAt >= before && two.sampledAt <= Date.now());
    assert(two.cpu.userMicros + two.cpu.systemMicros >= one.cpu.userMicros + one.cpu.systemMicros);
    assert.equal(one.measuredProcess, "core-web");
});

test("live resource route uses existing admin access and does not change the legacy system response", async () => {
    const admin = randomUUID();
    const scoped = randomUUID();
    const prior = process.env.AGENT_CONSOLE_TOKENS;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-fixture"], permissions: ["project:read"] } });
    const app = await bootApp(admin);
    try {
        const endpoint = app.base + schema.path;
        const auth = { headers: { authorization: "Bearer " + admin } };
        assert.equal((await fetch(endpoint)).status, 401);
        const denial = await fetch(endpoint, { headers: { authorization: "Bearer " + scoped } });
        assert.equal(denial.status, 403);
        assert.equal((await denial.json()).code, "OS_SYSTEM_FORBIDDEN");
        const query = await fetch(endpoint + "?view=example", auth);
        assert.equal(query.status, 400);
        assert.equal((await query.json()).code, "OS_CORE_RESOURCES_QUERY");
        assert.equal((await fetch(endpoint, { ...auth, method: "POST" })).status, 405);
        const response = await fetch(endpoint, auth);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const sample = await response.json();
        assert(validSample(sample), JSON.stringify(validSample.errors));
        assert(sample.heap.limitBytes > 0 && sample.rssBytes > 0);
        const legacy = await (await fetch(app.base + routes.system.path, auth)).json();
        assert.deepEqual(Object.keys(legacy.core), ["rssBytes", "heapUsedBytes", "uptimeSeconds"]);
    } finally {
        await app.close();
        if (prior === undefined) delete process.env.AGENT_CONSOLE_TOKENS;
        else process.env.AGENT_CONSOLE_TOKENS = prior;
    }
});
