"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, generateKeyPairSync, sign, randomUUID } = require("node:crypto");
const { fork } = require("node:child_process");
const { test } = require("node:test");
assert(process.argv.length <= 3, "Choose at most one audited private distribution path.");
const distribution = fs.realpathSync(process.argv[2] ?? path.join(__dirname, "../.."));
const component = relative => path.join(distribution, relative);
const { register, list: installed } = require(component("agent/os/Catalog"));
const { creatorPortability } = require(component("agent/os/CreatorPortability"));
const { creatorReviews } = require(component("agent/os/CreatorReviews"));
const [app,, widget] = require(component("docs/agent-os/package-manifest-v1-examples.json"));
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
    let secondNow = 2000, monotonic = 0;
    const cfg = { directory: dir, issuer: "fixture-creator-issuer", audience: "agent-os-creators:fixture-workspace", publicKey, now: () => secondNow * 1000, reviewClock: () => monotonic };
    const session = (subject, overrides, keys = {}) => {
        const claims = { iss: cfg.issuer, aud: cfg.audience, sub: subject, iat: secondNow, exp: secondNow + 120, ...overrides };
        const unsigned = `${json(keys.header ?? header).toString("base64url")}.${json(claims).toString("base64url")}`;
        return `${unsigned}.${sign(null, Buffer.from(unsigned), keys.privateKey ?? privateKey).toString("base64url")}`;
    };
    return { api: creatorPortability(cfg), cfg, a: session(actorA), b: session(actorB), c: session(actorC), session, dir, second, catalog,
        tick: seconds => { secondNow += seconds; }, tickReviews: millis => { monotonic += millis; } };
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
        await assert.rejects(api.exportBackup(a, id, version, review.reviewSha256), code("REVIEW"));
        assert.match(review.reviewId, /^[A-Za-z0-9_-]{32}$/);
        const bytes = await api.exportBackup(a, id, version, review.reviewId);
        await assert.rejects(api.exportBackup(a, id, version, review.reviewId), code("REVIEW"));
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
        await assert.rejects(api.restoreDraft(c, bytes, preview.reviewId), code("REVIEW"));
        await assert.rejects(api.restoreDraft(b, bytes, review.reviewId), code("REVIEW"));
        await assert.rejects(api.restoreDraft(b, bytes, preview.reviewSha256), code("REVIEW"));
        const restored = await api.restoreDraft(b, bytes, preview.reviewId);
        await assert.rejects(api.restoreDraft(b, bytes, preview.reviewId), code("REVIEW"));
        assert.equal(restored.state, "private-draft");
        assert.notEqual(restored.revision, created.revision);
        assert.equal(restored.id, created.id);
        await assert.rejects(api.previewExport(c, id, version), code("NOT_FOUND"));
        await assert.rejects(api.exportBackup(b, id, version, review.reviewId), code("REVIEW"));
        const ownReview = await api.previewExport(b, id, version);
        assert.deepEqual(await api.exportBackup(b, id, version, ownReview.reviewId), bytes);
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
    await assert.rejects(api.exportBackup(a, app.id, app.version, review.reviewId), code("AUTH"));
    const renewed = session(actorA);
    assert.equal((await api.list(renewed)).length, 1);
    assert.equal(JSON.parse(await api.exportBackup(renewed, app.id, app.version, review.reviewId)).sha256, review.sha256);
    assert.throws(() => creatorPortability({ ...f.cfg, publicKey: untrustedKey }), TypeError);
    assert.throws(() => creatorPortability({ ...f.cfg, audience: "generic-console" }), TypeError);
});

test("invalid artifacts, stale reviews and competing restores never replace a draft", linux, async t => {
    const f = fixture(t);
    const { api, a, b } = f;
    await api.createDraft(a, json(app));
    const selected = await api.previewExport(a, app.id, app.version);
    const artifact = await api.exportBackup(a, app.id, app.version, selected.reviewId);
    const { payload } = JSON.parse(artifact);
    const changed = { ...payload, definition: { ...payload.definition, body: "Different reviewed text" } };
    const wrongVersion = { ...payload, schemaVersion: 2 };
    const wrongField = { ...payload, owner: actorA };
    for (const input of [Buffer.alloc(33025), Buffer.from([0xc0, 0x80]), json({}), json({ sha256: "0".repeat(64), payload }),
        json({ sha256: digest(wrongVersion), payload: wrongVersion }), json({ sha256: digest(wrongField), payload: wrongField }),
        json({ sha256: digest(payload), payload, owner: actorA })]) {
        await assert.rejects(api.previewRestore(b, input), code("INVALID"));
        await assert.rejects(api.restoreDraft(b, input, selected.reviewId), code("INVALID"));
    }
    await assert.rejects(api.createDraft(b, json({ ...app, capabilities: [{ id: "fixture.capability" }] })), code("INVALID"));
    await assert.rejects(api.createDraft(b, json({ ...app, lifecycle: { mode: "operator-managed", autoStart: true } })), code("INVALID"));
    const reviewed = await api.previewRestore(b, artifact);
    await assert.rejects(api.restoreDraft(b, json({ sha256: digest(changed), payload: changed }), reviewed.reviewId), code("REVIEW"));
    const other = creatorPortability({ ...f.cfg, directory: f.second });
    await assert.rejects(other.restoreDraft(b, artifact, reviewed.reviewId), code("REVIEW"));
    assert.deepEqual(await other.list(b), []);
    assert.deepEqual(await api.list(b), []);
    const fresh = creatorPortability(f.cfg);
    await assert.rejects(fresh.restoreDraft(b, artifact, reviewed.reviewId), code("REVIEW"));
    const another = await fresh.previewRestore(b, artifact);
    const results = await Promise.allSettled([fresh.restoreDraft(b, artifact, another.reviewId), api.restoreDraft(b, artifact, reviewed.reviewId)]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].reason.code, "OS_CREATOR_OCCUPIED");
    await assert.rejects(api.restoreDraft(b, artifact, reviewed.reviewId), code("REVIEW"));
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

function worker(input, onReady = child => child.send("commit")) {
    return new Promise((resolve, reject) => {
        const child = fork(path.join(__dirname, "fixtures", "creator-restore.js"), [distribution], { stdio: ["pipe", "pipe", "pipe", "ipc"], timeout: 10000 });
        let output = "", errors = "";
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { errors += chunk; });
        child.on("message", phase => { if (phase === "prepared") onReady(child); });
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
    const artifact = await api.exportBackup(a, widget.id, widget.version, selection.reviewId);
    let expireAtWrite = false, clockReads = 0;
    const crossing = creatorPortability({ ...f.cfg, now: () => now() + (expireAtWrite && clockReads++ ? 120000 : 0) });
    const reviewC = await crossing.previewRestore(c, artifact);
    expireAtWrite = true;
    await assert.rejects(crossing.restoreDraft(c, artifact, reviewC.reviewId), code("AUTH"));
    assert.deepEqual(await api.list(c), []);
    const input = { settings: { directory, issuer, audience }, key: publicKey.export({ type: "spki", format: "pem" }),
        now: now(), assertion: b, artifact: artifact.toString("base64") };
    const waiting = [];
    const barrier = child => {
        waiting.push(child);
        if (waiting.length === 2) for (const ready of waiting) ready.send("commit");
    };
    const results = await Promise.all([worker(input, barrier), worker(input, barrier)]);
    assert.equal(waiting.length, 2);
    assert.equal(results.filter(result => result.state === "private-draft").length, 1);
    assert.equal(results.filter(result => ["RUN_LOCKED", "OS_CREATOR_OCCUPIED"].includes(result.code)).length, 1);
    assert.equal((await worker(input)).code, "OS_CREATOR_OCCUPIED");
    assert.deepEqual(await api.list(b), results.filter(result => result.state === "private-draft"));
});

test("an occupied package can be restored under a different explicitly reviewed ID without overwriting", linux, async t => {
    const f = fixture(t);
    const { api, a, b, c } = f;
    await api.createDraft(a, json(widget));
    const source = await api.previewExport(a, widget.id, widget.version);
    const backup = await api.exportBackup(a, widget.id, widget.version, source.reviewId);
    const existing = await api.createDraft(b, json({ ...widget, view: { ...widget.view, body: "Existing recipient draft" } }));
    const alternate = "fixture.copy";
    await assert.rejects(api.previewRestore(b, backup), code("OCCUPIED"));
    await assert.rejects(api.previewRestore(b, backup, "../other"), code("INVALID"));
    await assert.rejects(api.previewRestore(b, backup, { id: alternate }), code("INVALID"));
    const review = await api.previewRestore(b, backup, alternate);
    assert.equal(review.sourcePackageId, widget.id);
    assert.equal(review.definition.id, alternate);
    assert.equal(review.sha256, source.sha256);
    assert.deepEqual(review.definition, { ...source.definition, id: alternate });
    assert.deepEqual(await api.list(b), [existing]);
    await assert.rejects(api.restoreDraft(b, backup, review.reviewId), code("REVIEW"));
    await assert.rejects(api.restoreDraft(b, backup, review.reviewId, "fixture.other"), code("REVIEW"));
    await assert.rejects(api.restoreDraft(c, backup, review.reviewId, alternate), code("REVIEW"));
    const restored = await api.restoreDraft(b, backup, review.reviewId, alternate);
    assert.equal(restored.version, widget.version);
    assert.equal(restored.id, alternate);
    assert.deepEqual(await api.list(b), [existing, restored]);
    assert.deepEqual(await api.list(c), []);
    const oldDraft = await api.previewExport(b, widget.id, widget.version);
    assert.equal(oldDraft.definition.body, "Existing recipient draft");
    const newDraft = await api.previewExport(b, alternate, widget.version);
    const newBackup = JSON.parse(await api.exportBackup(b, alternate, widget.version, newDraft.reviewId));
    assert.deepEqual(newBackup.payload.definition, review.definition);
    assert.notEqual(newBackup.sha256, review.sha256);
});

test("review handles expire, are bounded, and do not cross service instances, owners or actions", linux, async t => {
    const f = fixture(t);
    const { api, a, b } = f;
    await api.createDraft(a, json(app));
    const old = await api.previewExport(a, app.id, app.version);
    f.tickReviews(90_000);
    await assert.rejects(api.exportBackup(a, app.id, app.version, old.reviewId), code("REVIEW"));
    const current = await api.previewExport(a, app.id, app.version);
    assert.equal(current.reviewSha256, old.reviewSha256);
    assert.notEqual(current.reviewId, old.reviewId);
    await assert.rejects(creatorPortability(f.cfg).exportBackup(a, app.id, app.version, current.reviewId), code("REVIEW"));
    const output = await api.exportBackup(a, app.id, app.version, current.reviewId);
    await assert.rejects(api.restoreDraft(a, output, current.reviewId), code("REVIEW"));
    await api.createDraft(b, json(app));
    const own = await api.previewExport(a, app.id, app.version);
    await assert.rejects(api.exportBackup(b, app.id, app.version, own.reviewId), code("REVIEW"));
    assert.equal(JSON.parse(await api.exportBackup(a, app.id, app.version, own.reviewId)).sha256, current.sha256);
    for (let i = 0; i < 8; i++) await api.previewExport(a, app.id, app.version);
    await assert.rejects(api.previewExport(a, app.id, app.version), code("REVIEW_LIMIT"));
    assert.equal((await api.previewExport(b, app.id, app.version)).definition.id, app.id);
    f.tickReviews(90_000);
    assert.equal((await api.previewExport(a, app.id, app.version)).definition.id, app.id);
});

test("the private review budget bounds aggregate memory and never evicts a live review silently", () => {
    let clock = 0;
    const store = creatorReviews(() => clock);
    const pinned = store.issue("creator-0", "export", "fixture-first");
    for (let i = 1; i < 512; i++) store.issue(`creator-${i}`, "restore", "fixture-binding");
    assert.throws(() => store.issue("new-owner", "export", "fixture-binding"), code("REVIEW_LIMIT"));
    assert.throws(() => store.take(pinned, "creator-0", "restore", "fixture-first"), code("REVIEW"));
    store.take(pinned, "creator-0", "export", "fixture-first");
    assert.throws(() => store.take(pinned, "creator-0", "export", "fixture-first"), code("REVIEW"));
    store.issue("new-owner", "export", "fixture-binding");
    clock = 90_000;
    for (let i = 0; i < 8; i++) store.issue("new-owner", "export", "fixture-binding");
});


test("reformatted but equivalent archive requires a new restore review, including an alternate destination", linux, async t => {
    const { api, a, b } = fixture(t);
    await api.createDraft(a, json(app));
    const exportReview = await api.previewExport(a, app.id, app.version);
    const archive = await api.exportBackup(a, app.id, app.version, exportReview.reviewId);
    const formatted = Buffer.from(JSON.stringify(JSON.parse(archive), null, 2) + "\n");
    assert.notDeepEqual(formatted, archive);
    const target = "fixture.exact-alternate";
    const earlier = await api.previewRestore(b, archive, target);
    const current = await api.previewRestore(b, formatted, target);
    assert.deepEqual(earlier.definition, current.definition);
    assert.equal(earlier.sha256, current.sha256);
    assert.equal(current.archiveSha256, createHash("sha256").update(formatted).digest("hex"));
    assert.notEqual(earlier.archiveSha256, current.archiveSha256);
    assert.notEqual(earlier.reviewSha256, current.reviewSha256);
    await assert.rejects(api.restoreDraft(b, formatted, earlier.reviewId, target), code("REVIEW"));
    assert.deepEqual(await api.list(b), []);
    await assert.rejects(api.restoreDraft(b, formatted, current.archiveSha256, target), code("REVIEW"));
    const restored = await api.restoreDraft(b, formatted, current.reviewId, target);
    assert.equal(restored.id, target);
    assert.equal(restored.state, "private-draft");
    assert.equal((await api.list(a))[0].id, app.id);
});
