"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const Ajv = require("ajv");
const { routes } = require("../../agent/os/HttpContract");
const { domainSchemas } = require("../../agent/os/DomainSchemas");
const manifests = require("../../docs/agent-os/package-manifest-v1-examples.json");

const sdk = import("../../web/public/desktop/sdk.js");
const contract = new Ajv({ strict: true, ownProperties: true });
const page = {
    schemaVersion: 1,
    cards: [
        { id: "sample.welcome-card", name: "Welcome Card", version: "1.0.0", status: "installed", body: "Sample text" },
        { id: "sample.service-card", name: "Service Card", version: "1.0.0", status: "access-required", body: null },
        { id: "sample.widget", name: "Widget", version: "1.0.0", kind: "widget", section: "Desktop", status: "disabled", body: null }
    ],
    nextOffset: 3, notesEnabled: true
};

function respond(t, queue) {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls.push({ url, options });
        assert(queue.length, "A fixture response exists for this request");
        const [body, status = 200] = queue.shift();
        return Response.json(body, { status });
    });
    return calls;
}

test("operator SDK v1 matches documented manifests and exposes only existing frozen shell methods", async () => {
    const { OS } = await sdk;
    assert.deepEqual(Object.keys(OS), ["schemaVersion", "app", "notes", "storage"]);
    assert.deepEqual(Object.keys(OS.app), ["cards"]);
    assert.deepEqual(Object.keys(OS.notes), ["read", "save"]);
    assert.deepEqual(Object.keys(OS.storage), ["project", "app"]);
    assert(Object.isFrozen(OS) && Object.isFrozen(OS.app) && Object.isFrozen(OS.notes) && Object.isFrozen(OS.storage) && Object.isFrozen(OS.storage.app));
    assert.deepEqual(Object.keys(OS.storage.app), ["notes"]);
    assert.equal(domainSchemas.manifest.properties.sdkVersion.const, OS.schemaVersion);
    assert.equal(domainSchemas.runtime.properties.sdkVersion.const, OS.schemaVersion);
    assert(manifests.length > 0 && manifests.every(manifest => manifest.sdkVersion === OS.schemaVersion));
    assert.equal(routes.cards.auth, "console-admin");
    assert.equal(routes.notes.auth, "console-admin");
    assert.equal(routes.saveNotes.auth, "console-admin");
});

test("server-valid catalog and notes responses match the declared client types and existing routes", async t => {
    const { OS } = await sdk;
    const original = { schemaVersion: 1, revision: 0, text: "", updatedAt: null };
    const saved = { schemaVersion: 1, revision: 1, text: "Fixture note", updatedAt: 1_700_000_000_000 };
    assert(contract.compile(routes.cards.success)(page));
    assert(contract.compile(routes.notes.success)(original));
    assert(contract.compile(routes.saveNotes.success)(saved));
    const calls = respond(t, [[page], [original], [saved]]);
    assert.deepEqual(await OS.app.cards(0, "Welcome Card"), page);
    assert.deepEqual(await OS.notes.read(), original);
    assert.deepEqual(await OS.notes.save(0, saved.text), saved);
    assert.equal(calls[0].url, routes.cards.path + "?offset=0&limit=50&q=Welcome+Card");
    assert.equal(calls[1].url, routes.notes.path);
    assert.equal(calls[2].url, routes.saveNotes.path);
    assert.equal(calls[2].options.method, "PUT");
    assert.deepEqual(JSON.parse(calls[2].options.body), { revision: 0, text: saved.text });
    assert(calls.every(({ options }) => options.credentials === "same-origin" && options.cache === "no-store"));
});

test("catalog unavailability stays distinct from successful empty and incompatible responses", async t => {
    const { OS } = await sdk;
    respond(t, [[{ error: "Disabled" }, 404], [{ ...page, cards: [], nextOffset: null }],
        [{ ...page, schemaVersion: 2 }], [{ ...page, nextOffset: 0 }], [{ ...page, notesEnabled: "yes" }],
        [{ ...page, cards: [{ ...page.cards[0], version: null }] }]]);
    const off = await OS.app.cards();
    assert.deepEqual(off, { schemaVersion: 1, cards: [], nextOffset: null, notesEnabled: false, catalogAvailable: false });
    assert.deepEqual(await OS.app.cards(), { ...page, cards: [], nextOffset: null });
    for (let i = 0; i < 4; i++) await assert.rejects(OS.app.cards(), /Unsupported Agent OS cards contract/);
});

test("notes keep compare-and-save conflicts and reject an incompatible revision or timestamp", async t => {
    const { OS } = await sdk;
    const original = { schemaVersion: 1, revision: 0, text: "", updatedAt: null };
    respond(t, [[{ code: "OS_NOTES_CONFLICT", error: "Fixture conflict" }, 409],
        [{ ...original, schemaVersion: 2 }], [{ ...original, revision: -1 }], [{ ...original, updatedAt: "yesterday" }]]);
    await assert.rejects(OS.notes.save(0, "Updated note"), error => error.code === "OS_NOTES_CONFLICT");
    for (let i = 0; i < 3; i++) await assert.rejects(OS.notes.read(), /Unexpected Notes response/);
});


test("App Storage projects one fixed logical Notes document via its existing read gate", async t => {
    const { OS } = await sdk;
    const calls = respond(t, [[{ schemaVersion: 1, revision: 1, text: "Fixture café", updatedAt: 100, path: "not projected" }],
        [{ code: "OS_NOTES_FORBIDDEN" }, 403], [{ code: "OS_NOTES_DISABLED" }, 404]]);
    assert.deepEqual(await OS.storage.app.notes(), { name: "Notes.txt", revision: 1, text: "Fixture café" });
    await assert.rejects(OS.storage.app.notes(), { code: "OS_NOTES_FORBIDDEN", status: 403 });
    await assert.rejects(OS.storage.app.notes(), { code: "OS_NOTES_DISABLED", status: 404 });
    assert(calls.every(item => item.url === routes.notes.path && !item.options.method));
});


test("same versioned SDK reads a registered card and saves a note through a real loopback Core", async t => {
    const { OS } = await sdk;
    const { bootApp } = require("../../ci/visual/harness");
    const { register } = require("../../agent/os/Catalog");
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-sdk-contract-"));
    const catalog = process.env.AGENT_OS_DECLARATIVE_CATALOG;
    const notes = process.env.AGENT_OS_ENABLE_NOTES;
    process.env.AGENT_OS_DECLARATIVE_CATALOG = fixture;
    process.env.AGENT_OS_ENABLE_NOTES = "1";
    const key = randomUUID();
    let app;
    try {
        register(fixture, manifests[0], { actor: "fixture", correlationId: "desktop-sdk-live", at: 0 });
        app = await bootApp(key);
        const fetchLocal = globalThis.fetch.bind(globalThis);
        t.mock.method(globalThis, "fetch", (input, options) => {
            const resolved = new URL(input, app.base);
            assert.equal(resolved.origin, app.base);
            assert([routes.cards.path, routes.notes.path].includes(resolved.pathname));
            const headers = new Headers(options.headers);
            headers.set("authorization", "Bearer " + key);
            return fetchLocal(resolved, { ...options, headers });
        });
        const found = await OS.app.cards(0, manifests[0].id);
        assert.deepEqual(found.cards, [{ id: manifests[0].id, name: manifests[0].name,
            version: manifests[0].version, status: "installed", body: manifests[0].view.body }]);
        assert.equal(found.notesEnabled, true);
        const before = await OS.notes.read();
        assert.deepEqual(before, { schemaVersion: 1, revision: 0, text: "", updatedAt: null });
        const result = await OS.notes.save(before.revision, "Temporary desktop SDK note.");
        assert.equal(result.revision, 1);
        assert.deepEqual(await OS.notes.read(), result);
    } finally {
        if (app) await app.close();
        if (catalog === undefined) delete process.env.AGENT_OS_DECLARATIVE_CATALOG;
        else process.env.AGENT_OS_DECLARATIVE_CATALOG = catalog;
        if (notes === undefined) delete process.env.AGENT_OS_ENABLE_NOTES;
        else process.env.AGENT_OS_ENABLE_NOTES = notes;
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});
