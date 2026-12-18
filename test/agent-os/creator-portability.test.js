"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, generateKeyPairSync, sign, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { test } = require("node:test");
const { register, list: installed } = require("../../agent/os/Catalog");
const { creatorPortability } = require("../../agent/os/CreatorPortability");
const [app,, widget] = require("../../docs/agent-os/package-manifest-v1-examples.json");
const actorA = "fixture-subject-alpha", actorB = "fixture-subject-bravo", actorC = "fixture-subject-charlie";
const json = input => Buffer.from(JSON.stringify(input));
const digest = input => createHash("sha256").update(json(input)).digest("hex");
const header = { alg: "EdDSA", typ: "agent-os-creator+jwt" };
const code = name => ({ code: `OS_CREATOR_${name}` });
const linux = { skip: process.platform !== "linux" && "Private storage mode is currently verified only on Linux" };

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-creators café-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = fs.mkdtempSync(path.join(root, "private-drafts-"));
    const second = fs.mkdtempSync(path.join(root, "other-drafts-"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const catalog = path.join(root, "installed");
    let secondNow = 2000;
    const cfg = { directory: dir, issuer: "fixture-creator-issuer", audience: "agent-os-creators:fixture-workspace", publicKey, now: () => secondNow * 1000 };
    const session = (subject, overrides, keys = {}) => {
        const claims = { iss: cfg.issuer, aud: cfg.audience, sub: subject, iat: secondNow, exp: secondNow + 120, ...overrides };
        const unsigned = `${json(keys.header ?? header).toString("base64url")}.${json(claims).toString("base64url")}`;
        return `${unsigned}.${sign(null, Buffer.from(unsigned), keys.privateKey ?? privateKey).toString("base64url")}`;
    };
    return { api: creatorPortability(cfg), cfg, a: session(actorA), b: session(actorB), c: session(actorC), session, dir, second, catalog,
        tick: seconds => { secondNow += seconds; } };
}

for (const manifest of [app, widget]) {
    test(`creator-owned ${manifest.type} round trip and independent recipient ownership`, linux, async t => {
        const f = fixture(t);
        const { api, a, b, c } = f;
        const { id, version } = manifest;
        const legacy = { ...app, id: "fixture.legacy" };
        register(f.catalog, legacy, { actor: "fixture-operator", correlationId: randomUUID() });
        const before = fs.readFileSync(path.join(f.catalog, "catalog.json"));
        const created = await api.createDraft(a, json(manifest));
        await api.createDraft(a, json({ ...app, id: "fixture.other", name: "Unrelated content fixture" }));
        assert.deepEqual((await api.list(a))[0], created);
        assert.deepEqual(await api.list(b), []);
        const capture = error => ({ code: error.code, message: error.message });
        assert.deepEqual(await api.previewExport(b, id, version).catch(capture), await api.previewExport(b, "fixture.absent", version).catch(capture));
        await assert.rejects(api.previewExport(a, legacy.id, legacy.version), code("NOT_FOUND"));
        await assert.rejects(api.previewExport(a, id, "9.0.0"), code("NOT_FOUND"));
        const review = await api.previewExport(a, id, version);
        const bytes = await api.exportBackup(a, id, version, review.reviewSha256);
        const contents = bytes.toString();
        for (const privateValue of [actorA, actorB, f.cfg.issuer, created.revision, "Unrelated content fixture", "sourceId", "capabilities", "lifecycle", '"owner"']) {
            assert(!contents.includes(privateValue), privateValue);
        }
        assert.equal(JSON.parse(contents).sha256, review.sha256);
        assert.equal(review.definition.body, manifest.view.body);
        const preview = await api.previewRestore(b, bytes);
        assert.equal(preview.activation, "none");
        assert.equal(preview.destination, "private-drafts");
        assert.deepEqual(preview.definition, review.definition);
        await assert.rejects(api.restoreDraft(c, bytes, preview.reviewSha256), code("REVIEW"));
        await assert.rejects(api.restoreDraft(b, bytes, review.reviewSha256), code("REVIEW"));
        const restored = await api.restoreDraft(b, bytes, preview.reviewSha256);
        assert.equal(restored.state, "private-draft");
        assert.notEqual(restored.revision, created.revision);
        assert.equal(restored.id, created.id);
        await assert.rejects(api.previewExport(c, id, version), code("NOT_FOUND"));
        await assert.rejects(api.exportBackup(b, id, version, review.reviewSha256), code("REVIEW"));
        const ownReview = await api.previewExport(b, id, version);
        assert.deepEqual(await api.exportBackup(b, id, version, ownReview.reviewSha256), bytes);
        assert.deepEqual(await creatorPortability(f.cfg).list(b), [restored]);
        assert.deepEqual(installed(f.catalog), [legacy]);
        assert.deepEqual(fs.readFileSync(path.join(f.catalog, "catalog.json")), before);
        for (const name of fs.readdirSync(f.dir)) {
            assert.match(name, /^[a-f0-9]{64}\.creator-drafts\.json$/);
            assert.equal(fs.statSync(path.join(f.dir, name)).mode & 0o777, 0o600);
            const stored = fs.readFileSync(path.join(f.dir, name), "utf8");
            for (const value of [actorA, actorB, f.cfg.issuer, a, b]) assert(!stored.includes(value));
        }
    });
}

test("only explicitly trusted, short-lived, workspace-specific signatures identify creators", linux, async t => {
    const f = fixture(t);
    const { api, a, session } = f;
    const untrustedKey = generateKeyPairSync("ed25519").privateKey;
    const claims = [
        undefined, {}, "fixture-console-admin", "fixture-project-key", a + "=", a + ".extra", "x".repeat(2049),
        session(actorA, { iss: "other-issuer" }), session(actorA, { aud: "agent-os-creators:other" }),
        session(actorA, { iat: 2001 }), session(actorA, { exp: 2000 }), session(actorA, { exp: 2121 }),
        session(actorA, { email: "fixture@example.invalid" }), session("invalid subject"),
        session(actorA, {}, { privateKey: untrustedKey }), session(actorA, {}, { header: { ...header, typ: "JWT" } })
    ];
    for (const identity of claims) {
        await assert.rejects(api.list(identity), code("AUTH"));
        await assert.rejects(api.createDraft(identity, json(app)), code("AUTH"));
    }
    assert.deepEqual(fs.readdirSync(f.dir), []);
    await api.createDraft(a, json(app));
    const review = await api.previewExport(a, app.id, app.version);
    f.tick(120);
    await assert.rejects(api.exportBackup(a, app.id, app.version, review.reviewSha256), code("AUTH"));
    const renewed = session(actorA);
    assert.equal((await api.list(renewed)).length, 1);
    assert.equal(JSON.parse(await api.exportBackup(renewed, app.id, app.version, review.reviewSha256)).sha256, review.sha256);
    assert.throws(() => creatorPortability({ ...f.cfg, publicKey: untrustedKey }), TypeError);
    assert.throws(() => creatorPortability({ ...f.cfg, audience: "generic-console" }), TypeError);
});

test("invalid artifacts, stale reviews and competing restores never replace a draft", linux, async t => {
    const f = fixture(t);
    const { api, a, b } = f;
    await api.createDraft(a, json(app));
    const selected = await api.previewExport(a, app.id, app.version);
    const artifact = await api.exportBackup(a, app.id, app.version, selected.reviewSha256);
    const { payload } = JSON.parse(artifact);
    const changed = { ...payload, definition: { ...payload.definition, body: "Different reviewed text" } };
    const wrongVersion = { ...payload, schemaVersion: 2 };
    const wrongField = { ...payload, owner: actorA };
    for (const input of [Buffer.alloc(33025), Buffer.from([0xc0, 0x80]), json({}), json({ sha256: "0".repeat(64), payload }),
        json({ sha256: digest(wrongVersion), payload: wrongVersion }), json({ sha256: digest(wrongField), payload: wrongField }),
        json({ sha256: digest(payload), payload, owner: actorA })]) {
        await assert.rejects(api.previewRestore(b, input), code("INVALID"));
        await assert.rejects(api.restoreDraft(b, input, selected.reviewSha256), code("INVALID"));
    }
    await assert.rejects(api.createDraft(b, json({ ...app, capabilities: [{ id: "fixture.capability" }] })), code("INVALID"));
    await assert.rejects(api.createDraft(b, json({ ...app, lifecycle: { mode: "operator-managed", autoStart: true } })), code("INVALID"));
    const reviewed = await api.previewRestore(b, artifact);
    await assert.rejects(api.restoreDraft(b, json({ sha256: digest(changed), payload: changed }), reviewed.reviewSha256), code("REVIEW"));
    const other = creatorPortability({ ...f.cfg, directory: f.second });
    await assert.rejects(other.restoreDraft(b, artifact, reviewed.reviewSha256), code("REVIEW"));
    assert.deepEqual(await other.list(b), []);
    assert.deepEqual(await api.list(b), []);
    const fresh = creatorPortability(f.cfg);
    const results = await Promise.allSettled([fresh.restoreDraft(b, artifact, reviewed.reviewSha256), api.restoreDraft(b, artifact, reviewed.reviewSha256)]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].reason.code, "OS_CREATOR_OCCUPIED");
    assert.deepEqual(await api.list(b), [results[0].value]);
    await assert.rejects(api.previewRestore(b, artifact), code("OCCUPIED"));
    await assert.rejects(api.createDraft(b, json({ ...app, version: "2.0.0" })), code("OCCUPIED"));
});

test("unsafe storage and another creator's unavailable state do not cause fallback or disclosure", linux, async t => {
    const f = fixture(t);
    await f.api.createDraft(f.a, json(app));
    const [name] = fs.readdirSync(f.dir);
    fs.chmodSync(path.join(f.dir, name), 0o644);
    await assert.rejects(f.api.list(f.a), code("STORAGE"));
    assert.deepEqual(await f.api.list(f.b), []);
    fs.chmodSync(f.dir, 0o755);
    await assert.rejects(f.api.list(f.b), code("STORAGE"));
    assert.throws(() => creatorPortability(f.cfg), code("STORAGE"));
    const moved = `${f.second}-renamed`;
    const other = creatorPortability({ ...f.cfg, directory: f.second });
    fs.renameSync(f.second, moved);
    fs.mkdirSync(f.second, { mode: 0o700 });
    await assert.rejects(other.list(f.a), code("STORAGE"));
});

function worker(input) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(__dirname, "fixtures", "creator-restore.js")], { timeout: 10000 });
        let output = "", errors = "";
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { errors += chunk; });
        child.on("error", reject);
        child.on("close", exit => {
            if (exit !== 0) { reject(new Error(`Creator restore fixture exited ${exit}: ${errors}`)); return; }
            try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
        });
        child.stdin.end(JSON.stringify(input));
    });
}

test("separate process restore race stores just one result; an expired session cannot complete a reviewed write", linux, async t => {
    const f = fixture(t);
    const { api, a, b, c } = f;
    const { directory, issuer, audience, publicKey, now } = f.cfg;
    await api.createDraft(a, json(widget));
    const selection = await api.previewExport(a, widget.id, widget.version);
    const artifact = await api.exportBackup(a, widget.id, widget.version, selection.reviewSha256);
    const reviewC = await api.previewRestore(c, artifact);
    let clockReads = 0;
    const crossing = creatorPortability({ ...f.cfg, now: () => now() + (clockReads++ ? 120000 : 0) });
    await assert.rejects(crossing.restoreDraft(c, artifact, reviewC.reviewSha256), code("AUTH"));
    assert.deepEqual(await api.list(c), []);
    const reviewed = await api.previewRestore(b, artifact);
    const input = { settings: { directory, issuer, audience }, key: publicKey.export({ type: "spki", format: "pem" }),
        now: now(), assertion: b, artifact: artifact.toString("base64"), review: reviewed.reviewSha256 };
    const results = await Promise.all([worker(input), worker(input)]);
    assert.equal(results.filter(result => result.state === "private-draft").length, 1);
    assert.equal(results.filter(result => ["RUN_LOCKED", "OS_CREATOR_OCCUPIED"].includes(result.code)).length, 1);
    assert.equal((await worker(input)).code, "OS_CREATOR_OCCUPIED");
    assert.deepEqual(await api.list(b), results.filter(result => result.state === "private-draft"));
});
