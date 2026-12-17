"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const manifest = require("../../docs/agent-os/example-card.json");
const token = "validation-admin-fixture-only";
const scoped = "validation-scoped-fixture-only";

async function main() {
    delete process.env.AGENT_OS_DECLARATIVE_CATALOG;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-fixture"], permissions: ["project:read"] } });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-validation-api-"));
    let app;
    try {
        app = await bootApp(token);
        const endpoint = `${app.base}/api/agent-os/v1/validation-status`;
        const get = credential => fetch(endpoint, { headers: credential ? { authorization: `Bearer ${credential}` } : {} });
        assert.equal((await get()).status, 401);
        const forbidden = await get(scoped);
        assert.equal(forbidden.status, 403);
        assert.deepEqual(await forbidden.json(), { schemaVersion: 1, code: "OS_VALIDATION_FORBIDDEN", error: "An admin console session is required." });
        assert.equal((await get(token)).status, 404);
        process.env.AGENT_OS_DECLARATIVE_CATALOG = root;
        const pending = queue.enqueue(root, { ...manifest, id: "fixture.needs-review" }, { holdForReview: true, requestId: "fixture-private-key" });
        const complete = queue.enqueue(root, { ...manifest, view: { ...manifest.view, body: "private fixture label" } });
        assert.deepEqual(await workOnce(root), { taskId: complete, accepted: true });
        for (let i = 0; i < 10; i++) queue.enqueue(root, manifest, { readyAt: Date.now() + 60_000 });
        queue.enqueue(root, { ...manifest, id: "hidden.project-package", scope: { kind: "project", id: "prj-fixture" } }, { holdForReview: true });
        const response = await get(token);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const page = await response.json();
        assert.deepEqual(Object.keys(page).sort(), ["counts", "kind", "schemaVersion", "tasks", "truncated"]);
        assert.equal(page.schemaVersion, 1);
        assert.equal(page.kind, "manifest-validation");
        assert.equal(page.truncated, true);
        assert.equal(page.tasks.length, 10);
        assert.deepEqual(page.counts, { queued: 10, running: 0, blocked: 1, paused: 0, completed: 1, failed: 0, cancelled: 0 });
        queue.reviewTask(root, pending, false, Date.now() + 10);
        const focused = await (await get(token)).json();
        assert.equal(focused.counts.cancelled, 1);
        assert.equal(focused.tasks.find(row => row.id === pending)?.reviewRequired, false);
        const raw = fs.readFileSync(path.join(root, "tasks.json"), "utf8");
        const decoded = JSON.parse(raw);
        decoded.tasks = decoded.tasks.filter(row => row.id === complete);
        fs.writeFileSync(path.join(root, "tasks.json"), JSON.stringify(decoded));
        const latest = await (await get(token)).json();
        const proof = latest.tasks[0].lastAttempt;
        assert.equal(proof.hasCheckpoint, true);
        assert.match(proof.worker, /^worker-/);
        assert.equal(Object.hasOwn(proof, "digest"), false);
        assert.equal(Object.hasOwn(latest.tasks[0], "lease"), false);
        assert.ok(proof.metrics.rssBytes > 0 && proof.metrics.cpuMicros >= 0);
        for (const marker of ["private fixture label", "hidden.project-package", "fixture-private-key", root]) {
            assert.ok(!JSON.stringify(page).includes(marker) && !JSON.stringify(latest).includes(marker));
        }
        fs.writeFileSync(path.join(root, ".restore-in-progress"), "partial fixture");
        const down = await get(token);
        assert.equal(down.status, 503);
        assert.deepEqual(await down.json(), { schemaVersion: 1, code: "OS_VALIDATION_UNAVAILABLE", error: "The validation queue could not be opened." });
        console.log("1/1 passed");
    } finally {
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
