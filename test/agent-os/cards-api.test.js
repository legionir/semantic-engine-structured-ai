"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const catalog = require("../../agent/os/Catalog");
const card = require("../../docs/agent-os/example-card.json");
const token = "cards-api-admin-test-fixture-only";
const scoped = "cards-api-scoped-test-fixture-only";
const meta = { actor: "fixture", correlationId: "cards-test", at: 0 };

async function main() {
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-cards"], permissions: ["project:read"] } });
    const app = await bootApp(token);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent os catalogue café-"));
    const get = (credential, query = "") => fetch(`${app.base}/api/agent-os/v1/cards${query}`, {
        headers: credential ? { authorization: `Bearer ${credential}` } : {}
    });
    try {
        const disabled = await get(token);
        assert.equal(disabled.status, 404);
        assert.equal((await disabled.json()).code, "OS_CATALOG_DISABLED");
        process.env.AGENT_OS_DECLARATIVE_CATALOG = dir;
        catalog.register(dir, card, meta);
        catalog.register(dir, { ...card, id: "other.card", name: "Other card" }, meta);
        catalog.register(dir, { ...card, scope: { kind: "project", id: "prj-cards" }, name: "Project draft" }, meta);
        catalog.register(dir, { ...card, id: "not.a-card", capabilities: ["storage.read"] }, meta);
        assert.equal((await get()).status, 401);
        const refused = await get(scoped);
        assert.equal(refused.status, 403);
        assert.equal((await refused.json()).code, "OS_CATALOG_FORBIDDEN");
        const first = await get(token, "?limit=1");
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("cache-control"), "no-store");
        assert.deepEqual(await first.json(), { schemaVersion: 1, cards: [{ id: "other.card", name: "Other card", version: card.version, body: card.view.body, status: "installed" }], nextOffset: 1, notesEnabled: false });
        const second = await get(token, "?offset=1&limit=1");
        assert.deepEqual(await second.json(), { schemaVersion: 1, cards: [{ id: card.id, name: card.name, version: card.version, body: card.view.body, status: "installed" }], nextOffset: null, notesEnabled: false });
        catalog.setEnabled(dir, card, false, meta);
        const suspended = await get(token, "?offset=1&limit=1");
        const result = await suspended.json();
        assert.deepEqual(result.cards, [{ id: card.id, name: card.name, version: card.version, body: null, status: "disabled" }]);
        const bad = await get(token, "?limit=0");
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).code, "OS_INVALID_PAGE");
        fs.writeFileSync(path.join(dir, "catalog.json"), "not a valid catalogue");
        const down = await get(token);
        assert.equal(down.status, 503);
        const message = await down.json();
        assert.equal(message.code, "OS_CATALOG_UNAVAILABLE");
        assert.ok(!message.error.includes(dir));
        console.log("1/1 passed");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        await app.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
