"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash, generateKeyPairSync, randomUUID, sign } = require("node:crypto");
const { test } = require("node:test");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { checkCreatorSessions } = require("./fixtures/creator-session-acceptance");
// The private pack gate can supply the audited extracted/installed tree.
// Never fall back to checkout files if an explicit distribution is incomplete.
assert(process.argv.length <= 3, "Choose at most one private audited distribution path.");
const distribution = fs.realpathSync(process.argv[2] ?? path.join(__dirname, "../.."));
const component = relative => path.join(distribution, relative);
const { register, rollback, remove, setEnabled } = require(component("agent/os/Catalog"));
const { creatorInstalledBackup, privateCatalogStamp } = require(component("agent/os/CreatorInstalledBackup"));
const { trustedCreatorIssuer, trustedCreatorSession } = require(component("agent/os/CreatorIdentity"));
const { creatorPortability } = require(component("agent/os/CreatorPortability"));
const { read } = require(component("agent/os/PlatformStore"));
const [app, service, widget] = require(component("docs/agent-os/package-manifest-v1-examples.json"));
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
    return { root, catalogFile, cfg, binding, bindings, a, b, session, identityTestKey: privateKey, api: creatorInstalledBackup({ ...cfg, bindings }),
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
        const { inspectInput } = await import(pathToFileURL(component("web/public/shared/portable-package.mjs")).href);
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

const listed = ({ id, version, name, type }) => ({ id, version, name, type });

test("creator selection lists only assigned current static metadata", linux, async t => {
    const f = fixture(t);
    const before = fs.readFileSync(f.catalogFile);
    assert.deepEqual(await f.api.list(f.a), [listed(app)]);
    assert.deepEqual(await f.api.list(f.b), [listed(widget)]);
    assert.deepEqual(await f.api.list(f.session("fixture-creator-c")), []);
    fs.renameSync(f.catalogFile, `${f.catalogFile}.held-for-fixture`);
    try {
        assert.deepEqual(await f.api.list(f.session("fixture-creator-c")), [], "an unassigned creator has no reason to consult the catalog");
        await assert.rejects(f.api.list(f.a), code("NOT_FOUND"));
    } finally { fs.renameSync(`${f.catalogFile}.held-for-fixture`, f.catalogFile); }
    await assert.rejects(f.api.list("fixture-console-admin"), code("AUTH"));
    await assert.rejects(f.api.list(f.session(actorA, { exp: 2000 })), code("AUTH"));
    const multiple = creatorInstalledBackup({ ...f.cfg, bindings: [f.binding(f.a, widget), f.bindings[0], f.binding(f.a, service)] });
    const expected = [listed(app), listed(widget)].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(await multiple.list(f.a), expected);
    assert.deepEqual(await multiple.list(f.b), []);
    assert.deepEqual(fs.readFileSync(f.catalogFile), before);
    setEnabled(f.cfg.directory, app, false, meta());
    assert.deepEqual(await f.api.list(f.a), []);
    const disabled = creatorInstalledBackup({ ...f.cfg, bindings: [f.binding(f.a, app)] });
    assert.deepEqual(await disabled.list(f.a), []);
    await assert.rejects(disabled.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
});

checkCreatorSessions({ linux, fixture, listed, app, widget, actorA, actorB, creatorPortability, creatorInstalledBackup, trustedCreatorSession });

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

function assignmentFixture(t) {
    const f = fixture(t);
    const issuerKey = createHash("sha256").update(f.cfg.publicKey.export({ type: "spki", format: "der" })).digest("hex");
    const directory = fs.mkdtempSync(path.join(f.root, "authority-"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    let clock = 67_000;
    const assignment = { directory, publicKey, maxLifetimeMs: 10_000, now: () => clock };
    const file = path.join(directory, "installed-creator-assignments.json");
    const payload = (sequence, bindings, time = {}) => ({ schemaVersion: 2, realm: f.bindings[0].realm, catalogStamp: f.bindings[0].catalogStamp,
        issuerKey, sequence, issuedAtMs: clock, expiresAtMs: clock + 9000, ...time, bindings });
    const envelope = (value, key = privateKey) => {
        const body = Buffer.from(JSON.stringify(value));
        const domain = Buffer.from("agent-os-installed-creator-assignments-v2\0");
        const signature = sign(null, Buffer.concat([domain, body]), key);
        return Buffer.from(JSON.stringify({ payload: body.toString("base64url"), signature: signature.toString("base64url") }));
    };
    const write = (bytes, fileName = file) => {
        const stage = `${fileName}.new`;
        fs.writeFileSync(stage, bytes, { mode: 0o600, flag: "wx" });
        fs.renameSync(stage, fileName);
    };
    const open = (overrides = {}) => creatorInstalledBackup({ ...f.cfg, assignment, ...overrides });
    return { ...f, assignment, file, payload, envelope, write, open, setTime: value => { clock = value; } };
}

test("signed creator selection follows a current withdrawal and rechecks before returning", linux, async t => {
    const f = assignmentFixture(t);
    const first = f.envelope(f.payload(1, f.bindings));
    const next = f.envelope(f.payload(2, [f.bindings[1]]));
    f.write(first);
    const normal = f.open();
    assert.deepEqual(await normal.list(f.a), [listed(app)]);
    let reads = 0;
    const racing = f.open({ assignment: { ...f.assignment, now: () => {
        if (++reads === 1) f.write(next);
        return 67_000;
    } } });
    await assert.rejects(racing.list(f.a), code("NOT_FOUND"));
    assert.deepEqual(await normal.list(f.a), []);
    assert.deepEqual(await normal.list(f.b), [listed(widget)]);
    f.write(first);
    await assert.rejects(normal.list(f.a), code("NOT_FOUND"));
});

test("signed private assignments are durable while reviews are not, and revoked bindings fail closed", linux, async t => {
    const f = assignmentFixture(t), { id, version } = app;
    const before = fs.readFileSync(f.catalogFile);
    const firstSnapshot = f.envelope(f.payload(1, f.bindings));
    f.write(firstSnapshot);
    const initial = f.open();
    const old = await initial.previewExport(f.a, id, version);
    const reloaded = f.open();
    await assert.rejects(reloaded.exportBackup(f.a, id, version, old.reviewId), code("REVIEW"));
    await assert.rejects(reloaded.previewExport(f.b, id, version), code("NOT_FOUND"));
    const current = await reloaded.previewExport(f.a, id, version);
    const verified = JSON.parse(await reloaded.exportBackup(f.a, id, version, current.reviewId));
    assert.equal(verified.payload.definition.body, app.view.body);
    const unspent = await initial.previewExport(f.a, id, version);
    f.write(f.envelope(f.payload(2, [f.bindings[1]])));
    await assert.rejects(initial.exportBackup(f.a, id, version, unspent.reviewId), code("NOT_FOUND"));
    await initial.previewExport(f.b, widget.id, widget.version);
    await assert.rejects(f.open().previewExport(f.a, id, version), code("NOT_FOUND"));
    f.write(firstSnapshot);
    await assert.rejects(initial.previewExport(f.a, id, version), code("NOT_FOUND"));
    f.write(f.envelope(f.payload(3, f.bindings)));
    await assert.rejects(initial.exportBackup(f.a, id, version, unspent.reviewId), code("REVIEW"));
    const fresh = await initial.previewExport(f.a, id, version);
    assert.deepEqual(JSON.parse(await initial.exportBackup(f.a, id, version, fresh.reviewId)), verified);
    assert(!JSON.stringify(verified).includes(f.bindings[0].owner));
    assert.deepEqual(fs.readFileSync(f.catalogFile), before);
});

test("assignment authority is distinct, fixed to the expected realm, and called again before release", linux, async t => {
    const f = assignmentFixture(t), { id, version } = app;
    assert.throws(() => f.open({ assignment: { ...f.assignment, publicKey: f.cfg.publicKey } }), TypeError);
    assert.throws(() => f.open({ bindings: f.bindings }), TypeError);
    const boundary = f.payload(1, f.bindings);
    const api = f.open();
    const forged = f.envelope(boundary, f.identityTestKey);
    const original = f.envelope(boundary);
    for (const bytes of [forged, f.envelope({ ...boundary, issuerKey: "f".repeat(64) }),
        f.envelope({ ...boundary, realm: "0".repeat(64) }), f.envelope({ ...boundary, catalogStamp: "0".repeat(64) }),
        Buffer.concat([original, Buffer.from("\n")]), Buffer.alloc(384 * 1024 + 1)]) {
        f.write(bytes);
        await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    }
    const alias = path.join(f.root, "assignment-link-target.json");
    fs.writeFileSync(alias, original, { mode: 0o600 });
    fs.unlinkSync(f.file);
    fs.symlinkSync(alias, f.file);
    await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    fs.unlinkSync(f.file);
    fs.linkSync(alias, f.file);
    await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    f.write(original);
    let withdraw = false;
    const duringRead = f.open({ reviewClock: () => {
        if (withdraw) { f.write(f.envelope(f.payload(2, []))); withdraw = false; }
        return 0;
    } });
    const review = await duringRead.previewExport(f.a, id, version);
    withdraw = true;
    await assert.rejects(duringRead.exportBackup(f.a, id, version, review.reviewId), code("NOT_FOUND"));
    await assert.rejects(duringRead.previewExport(f.a, id, version), code("NOT_FOUND"));
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
});

test("signed assignment expiry is checked at release and after re-initialization, apart from creator freshness", linux, async t => {
    const f = assignmentFixture(t), { id, version } = app;
    const boundary = 70_000;
    f.write(f.envelope(f.payload(1, f.bindings, { expiresAtMs: boundary })));
    assert.throws(() => f.open({ assignment: { ...f.assignment, maxLifetimeMs: 0 } }), TypeError);
    let expireDuringReview = false;
    const live = f.open({ reviewClock: () => {
        if (expireDuringReview) f.setTime(boundary);
        return 0;
    } });
    f.setTime(boundary - 1);
    const before = await live.previewExport(f.a, id, version);
    expireDuringReview = true;
    await assert.rejects(live.exportBackup(f.a, id, version, before.reviewId), code("NOT_FOUND"));
    await assert.rejects(live.previewExport(f.a, id, version), code("NOT_FOUND"));
    await assert.rejects(f.open().previewExport(f.session(actorA), id, version), code("NOT_FOUND"));
    f.setTime(boundary - 1);
    await assert.rejects(live.previewExport(f.a, id, version), code("NOT_FOUND"));
    f.setTime(boundary);
    f.write(f.envelope(f.payload(2, f.bindings)));
    const current = await live.previewExport(f.a, id, version);
    await assert.rejects(live.exportBackup(f.a, id, version, before.reviewId), code("REVIEW"));
    assert.equal(JSON.parse(await live.exportBackup(f.a, id, version, current.reviewId)).payload.definition.body, app.view.body);
});

test("invalid windows refuse and an expired observed withdrawal cannot restore prior authority", linux, async t => {
    const f = assignmentFixture(t), { id, version } = app;
    const original = f.envelope(f.payload(1, f.bindings));
    const api = f.open();
    for (const window of [{ schemaVersion: 1 }, { issuedAtMs: 67_001 }, { expiresAtMs: 67_000 }, { expiresAtMs: 77_001 }]) {
        f.write(f.envelope(f.payload(2, f.bindings, window)));
        await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    }
    f.write(original);
    assert.ok((await api.previewExport(f.a, id, version)).reviewId);
    f.write(f.envelope(f.payload(2, [], { expiresAtMs: 68_000 })));
    f.setTime(68_000);
    await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    f.write(original);
    await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
});

function checkpointFixture(t) {
    const f = assignmentFixture(t);
    const directory = fs.mkdtempSync(path.join(f.root, "floor-"));
    const file = path.join(directory, "installed-assignment-checkpoint.json");
    const keyDigest = key => createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex");
    const domain = hash(["agent-os-assignment-checkpoint-v1", privateCatalogStamp(directory), privateCatalogStamp(f.assignment.directory),
        f.bindings[0].catalogStamp, f.bindings[0].realm, keyDigest(f.cfg.publicKey), keyDigest(f.assignment.publicKey)]);
    const initialBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, domain, sequence: 0, digest: null }));
    const open = () => f.open({ assignment: { ...f.assignment, checkpointDirectory: directory } });
    return { ...f, directory, file, initialBytes, open, initialize: () => fs.writeFileSync(file, initialBytes, { flag: "wx", mode: 0o600 }) };
}

test("an observed withdrawal cannot be undone by replaying older signed bytes after re-initialization", linux, async t => {
    const f = checkpointFixture(t), { id, version } = app;
    const originalCatalog = fs.readFileSync(f.catalogFile);
    const grant = f.envelope(f.payload(1, f.bindings));
    f.write(grant);
    await assert.rejects(f.open().previewExport(f.a, id, version), code("NOT_FOUND"), "missing checkpoint is not initialized by a request");
    assert.equal(fs.existsSync(f.file), false);
    f.initialize();
    const reader = f.open();
    await reader.previewExport(f.a, id, version);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).sequence, 1);
    const withdrawn = f.envelope(f.payload(2, [], { expiresAtMs: 67_002 }));
    f.write(withdrawn);
    f.setTime(67_003);
    await assert.rejects(reader.previewExport(f.a, id, version), code("NOT_FOUND"));
    const saved = JSON.parse(fs.readFileSync(f.file));
    assert.equal(saved.sequence, 2, "an authenticated expired withdrawal raises the floor before it is refused");
    assert.equal(saved.digest, createHash("sha256").update(withdrawn).digest("hex"));
    f.write(grant);
    await assert.rejects(f.open().previewExport(f.a, id, version), code("NOT_FOUND"));
    f.write(f.envelope(f.payload(2, f.bindings)));
    await assert.rejects(f.open().previewExport(f.a, id, version), code("NOT_FOUND"), "a different signed snapshot cannot reuse the sequence");
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file)), saved);
    f.write(f.envelope(f.payload(3, f.bindings)));
    const refreshed = f.open();
    const approval = await refreshed.previewExport(f.a, id, version);
    assert.equal(JSON.parse(await refreshed.exportBackup(f.a, id, version, approval.reviewId)).payload.definition.body, app.view.body);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).sequence, 3);
    assert.deepEqual(fs.readFileSync(f.catalogFile), originalCatalog);
    assert.deepEqual(fs.readdirSync(f.directory), [path.basename(f.file)]);
});

test("invalid checkpoint, active lock and an identical directory clone never default to an empty floor", linux, async t => {
    const f = checkpointFixture(t), { id, version } = app;
    f.initialize();
    f.write(f.envelope(f.payload(1, f.bindings)));
    await f.open().previewExport(f.a, id, version);
    const lastGood = fs.readFileSync(f.file);
    const api = f.open();
    for (const corrupt of [Buffer.from("{}"), Buffer.alloc(513), Buffer.from(JSON.stringify({ ...JSON.parse(lastGood), domain: "0".repeat(64) }))]) {
        f.write(corrupt, f.file);
        await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
        assert.deepEqual(fs.readFileSync(f.file), corrupt);
    }
    f.write(lastGood, f.file);
    const lock = path.join(f.directory, "run.lock");
    fs.writeFileSync(lock, "{}", { mode: 0o600 });
    await assert.rejects(api.previewExport(f.a, id, version), code("NOT_FOUND"));
    assert.equal(fs.readFileSync(lock, "utf8"), "{}");
    fs.unlinkSync(lock);
    await api.previewExport(f.a, id, version);
    fs.renameSync(f.directory, `${f.directory}-original`);
    fs.mkdirSync(f.directory, { mode: 0o700 });
    fs.writeFileSync(f.file, lastGood, { mode: 0o600 });
    await assert.rejects(f.open().previewExport(f.a, id, version), code("NOT_FOUND"));
    assert.deepEqual(fs.readFileSync(f.file), lastGood);
});


function processAssignmentConfig(f) {
    const publicPem = key => key.export({ type: "spki", format: "pem" });
    const { catalogStamp, realm } = f.bindings[0];
    return { assignment: { directory: f.assignment.directory, publicKey: publicPem(f.assignment.publicKey),
        maxLifetimeMs: f.assignment.maxLifetimeMs, checkpointDirectory: f.directory }, catalogDirectory: f.cfg.directory,
        creatorPublicKey: publicPem(f.cfg.publicKey), realm, catalogStamp };
}

function processAssignmentReader(f) {
    const config = processAssignmentConfig(f);
    return now => {
        return JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "fixtures", "creator-assignment-reader.js"), distribution], {
            input: JSON.stringify({ ...config, now }), encoding: "utf8", timeout: 5000
        }));
    };
}

test("the retained private floor rejects a replay in a different Linux process", linux, t => {
    const f = checkpointFixture(t);
    f.initialize();
    const check = processAssignmentReader(f);
    const source = fs.readFileSync(f.catalogFile);
    const earlier = f.envelope(f.payload(1, f.bindings));
    f.write(earlier);
    assert.deepEqual(check(67_000), { available: true, count: 2 });
    f.write(f.envelope(f.payload(2, [])));
    assert.deepEqual(check(67_001), { available: true, count: 0 });
    const recorded = fs.readFileSync(f.file);
    f.write(earlier);
    assert.deepEqual(check(67_002), { available: false });
    assert.deepEqual(fs.readFileSync(f.file), recorded);
    assert.equal(JSON.parse(recorded).sequence, 2);
    f.write(f.envelope(f.payload(3, f.bindings)));
    assert.deepEqual(check(67_003), { available: true, count: 2 });
    assert.equal(JSON.parse(fs.readFileSync(f.file)).sequence, 3);
    assert.deepEqual(fs.readFileSync(f.catalogFile), source);
});


test("an abruptly stopped checkpoint lock holder does not clear the retained withdrawal", linux, async t => {
    const f = checkpointFixture(t);
    f.initialize();
    const original = f.envelope(f.payload(1, f.bindings));
    f.write(original);
    const current = f.open();
    await current.previewExport(f.a, app.id, app.version);
    f.write(f.envelope(f.payload(2, [])));
    await assert.rejects(current.previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    const recorded = fs.readFileSync(f.file);
    assert.equal(JSON.parse(recorded).sequence, 2);
    const probe = path.join(__dirname, "fixtures", "creator-assignment-reader.js");
    const child = spawn(process.execPath, [probe, distribution, "--hold-test-lock"], { stdio: ["pipe", "pipe", "inherit"] });
    const closed = once(child, "close");
    child.stdin.end(JSON.stringify({ directory: f.directory }));
    const expiry = AbortSignal.timeout(5000);
    let announced;
    try {
        announced = await Promise.race([once(child.stdout, "data", { signal: expiry }), closed]);
        assert.equal(String(announced[0]), "locked\n");
    } finally {
        child.kill("SIGKILL");
        assert.deepEqual(await closed, [null, "SIGKILL"]);
    }
    const lock = path.join(f.directory, "run.lock");
    const leftover = fs.readFileSync(lock);
    assert.equal(JSON.parse(leftover).pid, child.pid);
    f.write(f.envelope(f.payload(3, f.bindings)));
    await assert.rejects(f.open().previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    assert.deepEqual(fs.readFileSync(lock), leftover);
    assert.deepEqual(fs.readFileSync(f.file), recorded);
    // No other fixture process accesses this isolated directory after close.
    fs.unlinkSync(lock);
    f.write(original);
    await assert.rejects(f.open().previewExport(f.a, app.id, app.version), code("NOT_FOUND"));
    assert.deepEqual(fs.readFileSync(f.file), recorded);
    f.write(f.envelope(f.payload(3, f.bindings)));
    assert.ok((await f.open().previewExport(f.a, app.id, app.version)).reviewId);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).sequence, 3);
});


async function interruptCheckpoint(f, mode, now) {
    const probe = path.join(__dirname, "fixtures", "creator-assignment-reader.js");
    const child = spawn(process.execPath, [probe, distribution, mode], { stdio: ["pipe", "pipe", "inherit"] });
    const closed = once(child, "close");
    child.stdin.end(JSON.stringify({ ...processAssignmentConfig(f), now }));
    try {
        const message = await Promise.race([once(child.stdout, "data", { signal: AbortSignal.timeout(5000) }), closed]);
        assert.equal(String(message[0]), "checkpoint rename paused\n");
    } finally {
        child.kill("SIGKILL");
        assert.deepEqual(await closed, [null, "SIGKILL"]);
    }
    return child.pid;
}

test("process interruption on either side of replacement leaves one intact checkpoint and does not unlock it", linux, async t => {
    const f = checkpointFixture(t);
    const lock = path.join(f.directory, "run.lock");
    const check = processAssignmentReader(f);
    const catalog = fs.readFileSync(f.catalogFile);
    f.initialize();
    const original = f.envelope(f.payload(1, f.bindings));
    const withdrawal = f.envelope(f.payload(2, []));
    f.write(original);
    assert.deepEqual(check(67_000), { available: true, count: 2 });
    const before = fs.readFileSync(f.file);
    f.write(withdrawal);
    const interruptedBefore = await interruptCheckpoint(f, "--pause-before-rename", 67_001);
    assert.deepEqual(fs.readFileSync(f.file), before);
    const [pending] = fs.readdirSync(f.directory).filter(name => name.startsWith(`installed-assignment-checkpoint.json.tmp-${interruptedBefore}-`));
    assert.ok(pending);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory, pending))).sequence, 2);
    assert.equal(JSON.parse(fs.readFileSync(lock)).pid, interruptedBefore);
    assert.deepEqual(check(67_002), { available: false });
    assert.deepEqual(fs.readFileSync(f.file), before);
    // The child is stopped; only this fixture owns this directory now.
    fs.unlinkSync(lock);
    const interruptedAfter = await interruptCheckpoint(f, "--pause-after-rename", 67_003);
    const committed = fs.readFileSync(f.file);
    assert.equal(JSON.parse(committed).sequence, 2);
    assert.equal(JSON.parse(fs.readFileSync(lock)).pid, interruptedAfter);
    assert.deepEqual(check(67_004), { available: false });
    assert.deepEqual(fs.readFileSync(f.file), committed);
    fs.unlinkSync(lock);
    f.write(original);
    assert.deepEqual(check(67_005), { available: false });
    assert.deepEqual(fs.readFileSync(f.file), committed);
    f.write(withdrawal);
    assert.deepEqual(check(67_006), { available: true, count: 0 });
    assert.deepEqual(fs.readFileSync(f.catalogFile), catalog);
});

test("a different process with an earlier clock cannot reopen an observed expired assignment", linux, t => {
    const f = checkpointFixture(t);
    f.initialize();
    const check = processAssignmentReader(f);
    const before = f.envelope(f.payload(1, f.bindings, { expiresAtMs: 67_002 }));
    f.write(before);
    assert.deepEqual(check(67_001), { available: true, count: 2 });
    const { domain, sequence, digest, observedExpired } = JSON.parse(fs.readFileSync(f.file));
    assert.equal(observedExpired, false);
    f.write(Buffer.from(JSON.stringify({ schemaVersion: 1, domain, sequence, digest })), f.file);
    assert.deepEqual(check(67_001), { available: true, count: 2 }, "upgrade a valid pre-existing positive floor");
    assert.equal(JSON.parse(fs.readFileSync(f.file)).schemaVersion, 2);
    assert.deepEqual(check(67_002), { available: false });
    const dead = fs.readFileSync(f.file);
    assert.equal(JSON.parse(dead).observedExpired, true);
    assert.deepEqual(check(67_001), { available: false });
    assert.deepEqual(fs.readFileSync(f.file), dead);
    // A new authentic sequence is separate from the expired envelope.
    f.write(f.envelope(f.payload(2, f.bindings)));
    assert.deepEqual(check(67_003), { available: true, count: 2 });
    const current = JSON.parse(fs.readFileSync(f.file));
    assert.equal(current.sequence, 2);
    assert.equal(current.observedExpired, false);
});
