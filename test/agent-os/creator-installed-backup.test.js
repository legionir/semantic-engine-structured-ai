"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, generateKeyPairSync, randomUUID, sign } = require("node:crypto");
const { test } = require("node:test");
const { register, rollback, remove, setEnabled } = require("../../agent/os/Catalog");
const { creatorInstalledBackup, privateCatalogStamp } = require("../../agent/os/CreatorInstalledBackup");
const { trustedCreatorIssuer } = require("../../agent/os/CreatorIdentity");
const { creatorPortability } = require("../../agent/os/CreatorPortability");
const { read } = require("../../agent/os/PlatformStore");
const [app, service, widget] = require("../../docs/agent-os/package-manifest-v1-examples.json");
const laterApp = { ...app, version: "2.0.0", view: { ...app.view, body: "Replacement version fixture" } };
const unrelated = { ...app, id: "fixture.unassigned", view: { ...app.view, body: "Unrelated fixture text" } };
const actorA = "fixture-creator-a", actorB = "fixture-creator-b";
const hash = object => createHash("sha256").update(JSON.stringify(object)).digest("hex");
const code = name => ({ code: `OS_CREATOR_${name}` });
const meta = () => ({ actor: "fixture-operator", correlationId: randomUUID() });
const linux = { skip: process.platform !== "linux" && "Private Linux catalog identity is required" };

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-assigned café-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directory = path.join(root, "installed");
    for (const manifest of [app, widget, unrelated, service]) register(directory, manifest, meta());
    const catalogFile = path.join(directory, "catalog.json");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    let now = 2000, reviewNow = 0;
    const cfg = { directory, publicKey, issuer: "fixture-issuer", audience: "agent-os-creators:fixture", now: () => now * 1000, reviewClock: () => reviewNow };
    const session = (sub, claims = {}) => {
        const header = Buffer.from('{"alg":"EdDSA","typ":"agent-os-creator+jwt"}').toString("base64url");
        const body = Buffer.from(JSON.stringify({ iss: cfg.issuer, aud: cfg.audience, sub, iat: now, exp: now + 120, ...claims })).toString("base64url");
        const input = `${header}.${body}`;
        return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
    };
    const a = session(actorA), b = session(actorB);
    const { authenticate, realm } = trustedCreatorIssuer(cfg);
    const binding = (assertion, manifest) => {
        const event = read(directory).events.findLast(item => item.payload.packageId === manifest.id);
        return { id: manifest.id, version: manifest.version, manifestSha256: hash(manifest), owner: authenticate(assertion), realm,
            lifecycle: event.id, catalogStamp: privateCatalogStamp(directory) };
    };
    const bindings = [binding(a, app), binding(b, widget)];
    return { root, catalogFile, cfg, binding, bindings, a, b, session, api: creatorInstalledBackup({ ...cfg, bindings }),
        tick: seconds => { now += seconds; }, tickReview: ms => { reviewNow += ms; } };
}

for (const [manifest, actor] of [[app, "a"], [widget, "b"]]) {
    test(`only the assigned verified creator can back up the installed ${manifest.type}`, linux, async t => {
        const f = fixture(t);
        const { id, version } = manifest;
        const auth = f[actor], foreign = f[actor === "a" ? "b" : "a"];
        const before = fs.readFileSync(f.catalogFile);
        const error = ({ code, message }) => ({ code, message });
        const select = (a, i = id, v = version) => f.api.previewExport(a, i, v);
        const denied = await select(foreign).catch(error);
        assert.equal(denied.code, "OS_CREATOR_NOT_FOUND");
        for (const [i, v] of [["fixture.missing", version], [unrelated.id, version], [id, "9.0.0"], [id + "\n", version]]) {
            assert.deepEqual(await select(auth, i, v).catch(error), denied);
        }
        for (const identity of [actorA, "fixture-console-admin", "fixture-project-token", f.session(actorA, { exp: 2000 }), f.session(actorA, { aud: "agent-os-creators:other" })]) {
            await assert.rejects(select(identity), code("AUTH"));
        }
        const review = await select(auth);
        assert.equal(review.definition.body, manifest.view.body);
        assert.equal(review.activation, "none");
        assert.equal(review.destination, "backup-download");
        assert.deepEqual(Object.keys(review).sort(), ["activation", "definition", "destination", "includes", "reviewId", "sha256"]);
        const commit = (a, handle) => f.api.exportBackup(a, id, version, handle);
        await assert.rejects(commit(foreign, review.reviewId), code("NOT_FOUND"));
        await assert.rejects(commit(auth, review.sha256), code("REVIEW"));
        await assert.rejects(creatorInstalledBackup({ ...f.cfg, bindings: f.bindings }).exportBackup(auth, id, version, review.reviewId), code("REVIEW"));
        const bytes = await commit(auth, review.reviewId);
        await assert.rejects(commit(auth, review.reviewId), code("REVIEW"));
        const { inspectInput } = await import("../../web/public/shared/portable-package.mjs");
        const inspected = await inspectInput(JSON.parse(bytes));
        assert.deepEqual(inspected.definition, review.definition);
        assert.equal(inspected.sha256, review.sha256);
        const recipientDirectory = fs.mkdtempSync(path.join(f.root, "separate-drafts-"));
        const drafts = creatorPortability({ ...f.cfg, directory: recipientDirectory });
        const draftReview = await drafts.previewRestore(foreign, bytes);
        const restored = await drafts.restoreDraft(foreign, bytes, draftReview.reviewId);
        assert.equal(restored.state, "private-draft");
        assert.equal(restored.id, id);
        assert.deepEqual(await drafts.list(auth), []);
        await assert.rejects(select(foreign), code("NOT_FOUND"));
        const text = bytes.toString("utf8");
        for (const privateValue of [auth, actorA, actorB, f.cfg.issuer, f.cfg.directory, unrelated.view.body, ...f.bindings.flatMap(row => [row.owner, row.lifecycle, row.catalogStamp, row.manifestSha256]),
            "sourceId", "serviceGrant", '"owner"', '"scope"', '"enabled"', '"runtime"', '"capabilities"', review.reviewId]) {
            assert(!text.includes(privateValue), privateValue);
        }
        assert.deepEqual(fs.readFileSync(f.catalogFile), before);
    });
}

test("lifecycle changes and byte-identical reinstall do not inherit stale assignments", linux, async t => {
    const f = fixture(t);
    const { id, version } = app;
    const review = await f.api.previewExport(f.a, id, version);
    assert.equal(register(f.cfg.directory, app, meta()), "unchanged");
    register(f.cfg.directory, laterApp, meta());
    await assert.rejects(f.api.previewExport(f.a, id, laterApp.version), code("NOT_FOUND"));
    await assert.rejects(f.api.exportBackup(f.a, id, version, review.reviewId), code("NOT_FOUND"));
    rollback(f.cfg.directory, laterApp, meta());
    await assert.rejects(f.api.previewExport(f.a, id, version), code("NOT_FOUND"));
    remove(f.cfg.directory, app, meta());
    register(f.cfg.directory, app, meta());
    await assert.rejects(f.api.previewExport(f.a, id, version), code("NOT_FOUND"));
    const newApi = creatorInstalledBackup({ ...f.cfg, bindings: [f.binding(f.a, app)] });
    await newApi.previewExport(f.a, id, version);
    setEnabled(f.cfg.directory, app, false, meta());
    await assert.rejects(newApi.previewExport(f.a, id, version), code("NOT_FOUND"));
    const widgetReview = await f.api.previewExport(f.b, widget.id, widget.version);
    assert.equal(widgetReview.definition.body, widget.view.body);
});

test("assignment table and exact private catalog identity do not copy with the installation", linux, async t => {
    const f = fixture(t);
    const clone = fs.mkdtempSync(path.join(f.root, "identical-copy-"));
    fs.copyFileSync(f.catalogFile, path.join(clone, "catalog.json"));
    assert.throws(() => creatorInstalledBackup({ ...f.cfg, bindings: f.bindings, directory: clone }), TypeError);
    assert.throws(() => creatorInstalledBackup({ ...f.cfg, bindings: f.bindings, audience: "agent-os-creators:elsewhere" }), TypeError);
    assert.throws(() => creatorInstalledBackup({ ...f.cfg, bindings: [...f.bindings, f.bindings[0]] }), TypeError);
    const fake = creatorInstalledBackup({ ...f.cfg, bindings: [{ ...f.bindings[0], manifestSha256: "0".repeat(64) }] });
    await assert.rejects(fake.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    const nonstatic = creatorInstalledBackup({ ...f.cfg, bindings: [f.binding(f.a, service)] });
    await assert.rejects(nonstatic.previewExport(f.a, service.id, service.version), code("NOT_FOUND"));
    fs.chmodSync(f.catalogFile, 0o644);
    await assert.rejects(f.api.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    fs.chmodSync(f.catalogFile, 0o600);
    const linked = path.join(f.root, "hardlink-catalog.json");
    fs.linkSync(f.catalogFile, linked);
    await assert.rejects(f.api.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    fs.unlinkSync(linked);
    const marker = path.join(f.cfg.directory, ".restore-in-progress");
    fs.writeFileSync(marker, "fixture", { mode: 0o600 });
    await assert.rejects(f.api.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    fs.unlinkSync(marker);
    const before = fs.readFileSync(f.catalogFile);
    fs.renameSync(f.cfg.directory, path.join(f.root, "moved"));
    fs.mkdirSync(f.cfg.directory, { mode: 0o700 });
    fs.writeFileSync(f.catalogFile, before, { mode: 0o600 });
    await assert.rejects(f.api.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
});

test("reviews expire independently and creator freshness is checked again after taking a review", linux, async t => {
    const f = fixture(t), { id, version } = app;
    const old = await f.api.previewExport(f.a, id, version);
    f.tickReview(90_000);
    await assert.rejects(f.api.exportBackup(f.a, id, version, old.reviewId), code("REVIEW"));
    let advance = false;
    const fresh = creatorInstalledBackup({ ...f.cfg, bindings: f.bindings, reviewClock: () => { if (advance) f.tick(120); return 0; } });
    const review = await fresh.previewExport(f.a, id, version);
    advance = true;
    await assert.rejects(fresh.exportBackup(f.a, id, version, review.reviewId), code("AUTH"));
    advance = false;
    await assert.rejects(fresh.exportBackup(f.session(actorA), id, version, review.reviewId), code("REVIEW"));
});
