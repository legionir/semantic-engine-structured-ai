"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const catalog = require("../../agent/os/Catalog");
const { serviceCheckName } = require("../../agent/os/EventCatalog");
const card = require("../../docs/agent-os/example-card.json");
const provider = require("../../docs/agent-os/example-service.json");
const consumer = require("../../docs/agent-os/example-service-card.json");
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
    const audit = credential => fetch(`${app.base}/api/agent-os/v1/package-history`, {
        headers: credential ? { authorization: `Bearer ${credential}` } : {}
    });
    try {
        assert.equal((await audit(token)).status, 404);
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
        const matching = await get(token, "?q=WElcOMe&limit=1");
        assert.deepEqual((await matching.json()).cards.map(row => row.id), [card.id]);
        assert.deepEqual((await (await get(token, "?q=other.card")).json()).cards.map(row => row.id), ["other.card"]);
        assert.deepEqual((await (await get(token, "?q=Project%20draft")).json()).cards, []);
        assert.deepEqual((await (await get(token, "?q=not.a-card")).json()).cards, []);
        assert.equal((await get(scoped, "?q=welcome")).status, 403);
        for (const invalid of ["?q=a&q=b", `?q=${"a".repeat(101)}`, "?q=%00"]) {
            const badSearch = await get(token, invalid);
            assert.equal(badSearch.status, 400);
            assert.equal((await badSearch.json()).code, "OS_INVALID_SEARCH");
        }
        catalog.setEnabled(dir, card, false, meta);
        const suspended = await get(token, "?offset=1&limit=1");
        const result = await suspended.json();
        assert.deepEqual(result.cards, [{ id: card.id, name: card.name, version: card.version, body: null, status: "disabled" }]);
        const bad = await get(token, "?limit=0");
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).code, "OS_INVALID_PAGE");
        const normal = async item => (await (await get(token)).json()).cards.find(row => row.id === item.id);
        catalog.register(dir, consumer, meta);
        catalog.register(dir, { ...provider, scope: { kind: "project", id: "prj-cards" } }, meta);
        assert.equal((await normal(consumer)).status, "service-unavailable");
        assert.equal(await normal(provider), undefined);
        catalog.register(dir, provider, meta);
        assert.deepEqual(await normal(consumer), { id: consumer.id, name: consumer.name, version: consumer.version, status: "access-required", body: null });
        assert.equal(catalog.checkService(dir, consumer, meta).decision, "approval");
        assert.equal(catalog.serviceAccess(dir, consumer, true, meta), "granted");
        assert.equal(catalog.serviceAccess(dir, consumer, true, meta), "unchanged");
        const file = path.join(dir, "catalog.json");
        const beforeReads = fs.readFileSync(file, "utf8");
        assert.equal((await normal(consumer)).body, provider.view.body);
        assert.equal((await get(scoped, "?q=sample.service-card&capability=os.service.text.read&approval=true")).status, 403);
        assert.equal(fs.readFileSync(file, "utf8"), beforeReads);
        assert.equal(catalog.serviceAccess(dir, consumer, false, meta), "revoked");
        assert.equal((await normal(consumer)).body, null);
        const override = await get(token, "?q=sample.service-card&approval=true&scope=system");
        assert.equal((await override.json()).cards[0].body, null);
        catalog.serviceAccess(dir, consumer, true, meta);
        const nextProvider = { ...provider, version: "2.0.0", view: { ...provider.view, body: "New example data" } };
        catalog.register(dir, nextProvider, meta);
        assert.equal((await normal(consumer)).status, "access-required");
        catalog.rollback(dir, nextProvider, meta);
        assert.equal((await normal(consumer)).body, null);
        catalog.serviceAccess(dir, consumer, true, meta);
        catalog.setEnabled(dir, provider, false, meta);
        assert.equal((await normal(consumer)).status, "service-unavailable");
        catalog.setEnabled(dir, provider, true, meta);
        assert.equal((await normal(consumer)).status, "access-required");
        catalog.register(dir, { ...card, scope: { kind: "user", id: "fixture-private" }, name: "Private fixture" }, meta);
        assert.equal((await audit()).status, 401);
        const forbiddenHistory = await audit(scoped);
        assert.equal(forbiddenHistory.status, 403);
        assert.equal((await forbiddenHistory.json()).code, "OS_CATALOG_FORBIDDEN");
        const auditResponse = await audit(token);
        assert.equal(auditResponse.status, 200);
        assert.equal(auditResponse.headers.get("cache-control"), "no-store");
        const history = await auditResponse.json();
        assert.deepEqual(Object.keys(history).sort(), ["events", "schemaVersion", "truncated"]);
        assert.equal(history.schemaVersion, 1);
        assert.ok(history.events.length > 2 && history.events.length <= 20);
        assert.deepEqual(history.events[0], { id: history.events[0].id, name: "os.package.enabled.v1", at: 0, actor: "fixture", source: "catalog",
            packageId: provider.id, version: provider.version, findInLauncher: false });
        assert.equal(history.events.filter(row => row.packageId === card.id && row.name === "os.package.registered.v1").length, 1);
        assert.equal(history.events.find(row => row.packageId === "other.card")?.findInLauncher, true);
        assert.ok(!JSON.stringify(history).includes("fixture-private"));
        assert.ok(!history.events.some(row => row.name === serviceCheckName));
        fs.writeFileSync(path.join(dir, "catalog.json"), "not a valid catalogue");
        const down = await get(token);
        assert.equal(down.status, 503);
        const historyDown = await audit(token);
        assert.equal(historyDown.status, 503);
        assert.deepEqual(await historyDown.json(), { schemaVersion: 1, code: "OS_PACKAGE_HISTORY_UNAVAILABLE", error: "The package history could not be opened." });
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
