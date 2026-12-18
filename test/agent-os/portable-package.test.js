"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { register } = require("../../agent/os/Catalog");
const { validate } = require("../../agent/os/Contracts");
const [sampleApp,, sampleWidget] = require("../../docs/agent-os/package-manifest-v1-examples.json");
const serviceCard = require("../../docs/agent-os/example-service-card.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-portable-package.js");
const review = "--expect-sha256";

function fixture(t) {
    const area = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-portable-"));
    t.after(() => fs.rmSync(area, { recursive: true, force: true }));
    const root = path.join(area, "source catalog café");
    const catalog = path.join(root, "catalog.json");
    const exportPath = path.join(area, "chosen.agent-os-package.json");
    const target = path.join(area, "copy.agent-os-manifest.json");
    const other = { ...sampleApp, id: "sample.unrelated", name: "Unrelated definition fixture" };
    function seed(manifest) { register(root, manifest, { actor: "fixture", correlationId: randomUUID(), at: 0 }); }
    [sampleApp, sampleWidget, other, serviceCard].forEach(seed);
    return { area, root, catalog, exportPath, target, seed, call: (...args) => spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf8", timeout: 7000, env: { ...process.env, AGENT_ENV_FILE: "none" }
    }) };
}

function okay(output) {
    assert.equal(output.status, 0, output.stderr);
    return JSON.parse(output.stdout);
}

function failed(result, pattern) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
}

function exportFrom(f, item) {
    const preview = okay(f.call("preview-export", f.root, item.id, item.version));
    const result = okay(f.call("export", f.root, item.id, item.version, f.exportPath, review, preview.sha256));
    assert.equal(result.sha256, preview.sha256);
    return preview;
}

for (const item of [sampleApp, sampleWidget]) {
    test(`one ${item.type} round trips through separate CLI processes with nothing activated`, t => {
        const f = fixture(t);
        const before = fs.readFileSync(f.catalog);
        const preview = exportFrom(f, item);
        const { fileSha256, ...inspection } = okay(f.call("inspect", f.exportPath));
        assert.deepEqual(inspection, preview);
        const archive = fs.readFileSync(f.exportPath, "utf8");
        assert.equal(fileSha256, createHash("sha256").update(archive).digest("hex"));
        assert(!archive.includes("Unrelated definition fixture"));
        assert(!archive.includes("sourceId") && !archive.includes("scope") && !archive.includes("capabilities"));
        assert.equal(preview.definition.body, item.view.body);
        const restored = okay(f.call("restore-manifest", f.exportPath, f.target, review, preview.sha256));
        assert.equal(restored.activation, "not-registered");
        const manifest = validate("manifest", JSON.parse(fs.readFileSync(f.target, "utf8")));
        assert.deepEqual(manifest, { ...item, view: item.type === "widget" ? { ...item.view, sourceId: "portable" } : item.view });
        assert.deepEqual(fs.readFileSync(f.catalog), before);
        assert.deepEqual(fs.readdirSync(f.area).sort(), ["chosen.agent-os-package.json", "copy.agent-os-manifest.json", "source catalog café"].sort());
        if (process.platform !== "win32") {
            assert.equal(fs.statSync(f.exportPath).mode & 0o777, 0o600);
            assert.equal(fs.statSync(f.target).mode & 0o777, 0o600);
        }
    });
}

test("no unsupported or changed source, overwrite, fallback or automatic restore", t => {
    const f = fixture(t);
    failed(f.call("preview-export", f.root, serviceCard.id, serviceCard.version), /OS_PORTABLE_UNSUPPORTED/);
    failed(f.call("preview-export", f.root, "sample.missing", "1.0.0"), /OS_PORTABLE_NOT_FOUND/);
    const preview = exportFrom(f, sampleApp);
    const exactBytes = fs.readFileSync(f.exportPath);
    failed(f.call("export", f.root, sampleApp.id, sampleApp.version, f.exportPath, review, preview.sha256), /OS_PORTABLE_OCCUPIED/);
    assert.deepEqual(fs.readFileSync(f.exportPath), exactBytes);
    f.seed({ ...sampleApp, version: "2.0.0" });
    failed(f.call("export", f.root, sampleApp.id, sampleApp.version, f.exportPath, review, preview.sha256), /OS_PORTABLE_NOT_FOUND/);
    failed(f.call("restore-manifest", f.exportPath, f.target, review, "0".repeat(64)), /OS_PORTABLE_REVIEW/);
    assert.equal(fs.existsSync(f.target), false);
    fs.writeFileSync(f.target, "Existing fixture manifest");
    failed(f.call("restore-manifest", f.exportPath, f.target, review, preview.sha256), /OS_PORTABLE_OCCUPIED/);
    assert.equal(fs.readFileSync(f.target, "utf8"), "Existing fixture manifest");
});

test("damaged, oversized, unknown-format, and extra-field artifacts never reach destination staging", t => {
    const f = fixture(t);
    const preview = exportFrom(f, sampleWidget);
    const original = JSON.parse(fs.readFileSync(f.exportPath, "utf8"));
    fs.writeFileSync(f.exportPath, JSON.stringify({ ...original, sha256: "0".repeat(64) }));
    failed(f.call("inspect", f.exportPath), /OS_PORTABLE_INVALID/);
    for (const mutate of [value => { value.schemaVersion = 2; }, value => { value.definition.unexpected = "fixture data"; }]) {
        const payload = structuredClone(original.payload);
        mutate(payload);
        const sha256 = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
        fs.writeFileSync(f.exportPath, JSON.stringify({ payload, sha256 }));
        failed(f.call("restore-manifest", f.exportPath, f.target, review, sha256), /OS_PORTABLE_INVALID/);
        assert.equal(fs.existsSync(f.target), false);
    }
    fs.writeFileSync(f.exportPath, Buffer.alloc(64 * 1024, 32));
    failed(f.call("restore-manifest", f.exportPath, f.target, review, preview.sha256), /OS_PORTABLE_INVALID/);
    assert.equal(fs.existsSync(f.target), false);
    assert.deepEqual(fs.readdirSync(f.area).sort(), ["chosen.agent-os-package.json", "source catalog café"].sort());
});

test("a reviewed restore goes only to the exact catalog as a fresh disabled row", t => {
    const f = fixture(t);
    const { read } = require("../../agent/os/PlatformStore");
    const sourceBytes = fs.readFileSync(f.catalog);
    const sibling = path.join(f.area, "sibling catalog 東京");
    const destination = path.join(f.area, "destination catalog");
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.mkdirSync(sibling, { mode: 0o700 });
    const artifact = exportFrom(f, sampleApp);
    const plan = okay(f.call("preview-restore", f.exportPath, destination));
    assert.equal(plan.restoreAs, "disabled");
    assert.equal(plan.destination, fs.realpathSync(destination));
    assert.equal(plan.sha256, artifact.sha256);
    assert.notEqual(plan.reviewSha256, plan.sha256);
    assert.deepEqual(fs.readdirSync(destination), []);
    failed(f.call("restore-disabled", f.exportPath, sibling, "--expect-review", plan.reviewSha256), /OS_PORTABLE_REVIEW/);
    assert.deepEqual(fs.readdirSync(sibling), []);
    fs.renameSync(destination, path.join(f.area, "previous destination"));
    fs.mkdirSync(destination, { mode: 0o700 });
    failed(f.call("restore-disabled", f.exportPath, destination, "--expect-review", plan.reviewSha256), /OS_PORTABLE_REVIEW/);
    assert.deepEqual(fs.readdirSync(destination), []);
    const beforeFileChange = okay(f.call("preview-restore", f.exportPath, destination));
    const formatted = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(f.exportPath)), null, 2) + "\n");
    fs.writeFileSync(f.exportPath, formatted);
    const current = okay(f.call("inspect", f.exportPath));
    assert.equal(current.sha256, artifact.sha256);
    assert.equal(current.fileSha256, createHash("sha256").update(formatted).digest("hex"));
    assert.notEqual(current.fileSha256, beforeFileChange.fileSha256);
    failed(f.call("restore-manifest", f.exportPath, f.target, review, current.sha256, "--expect-file-sha256", beforeFileChange.fileSha256), /OS_PORTABLE_REVIEW/);
    assert.equal(fs.existsSync(f.target), false);
    okay(f.call("restore-manifest", f.exportPath, f.target, review, current.sha256, "--expect-file-sha256", current.fileSha256));
    failed(f.call("restore-disabled", f.exportPath, destination, "--expect-review", beforeFileChange.reviewSha256), /OS_PORTABLE_REVIEW/);
    assert.deepEqual(fs.readdirSync(destination), []);
    const fresh = okay(f.call("preview-restore", f.exportPath, destination));
    const restored = okay(f.call("restore-disabled", f.exportPath, destination, "--expect-review", fresh.reviewSha256));
    assert.equal(restored.activation, "restored-disabled");
    const { packages, events } = read(destination);
    assert.deepEqual(packages, [{ active: sampleApp, enabled: false, previous: null }]);
    assert.equal(events.length, 1);
    assert.equal(events[0].actor, "local-operator");
    assert.equal(events[0].payload.packageId, sampleApp.id);
    const destinationBytes = fs.readFileSync(path.join(destination, "catalog.json"));
    failed(f.call("restore-disabled", f.exportPath, destination, "--expect-review", fresh.reviewSha256), /OS_PORTABLE_OCCUPIED/);
    assert.deepEqual(fs.readFileSync(path.join(destination, "catalog.json")), destinationBytes);
    assert.deepEqual(fs.readFileSync(f.catalog), sourceBytes);
});

test("a local restored manifest can use a separately chosen ID without changing the archive", async () => {
    const { inspectInput, restoreManifestCopy, PackageFormatError } = await import("../../web/public/shared/portable-package.mjs");
    for (const item of [sampleApp, sampleWidget]) {
        const { output: backup } = await inspectInput(item);
        const original = JSON.stringify(backup);
        const incoming = await inspectInput(backup);
        assert.deepEqual(restoreManifestCopy(incoming.output, ""), { output: incoming.output, filename: incoming.filename });
        const target = `local.copy_${item.type}`;
        const { output, filename } = restoreManifestCopy(incoming.output, target);
        assert.deepEqual(validate("manifest", output), { ...incoming.output, id: target });
        assert.equal(filename, `${target}-${item.version}.agent-os-manifest.json`);
        assert.equal(incoming.output.id, item.id);
        assert.equal(JSON.stringify(backup), original);
        for (const invalid of ["Different.Name", " copy.id", "copy..id", "a".repeat(101), "copy/id", "copy.id\n", null]) {
            assert.throws(() => restoreManifestCopy(incoming.output, invalid), PackageFormatError);
        }
    }
});

test("unpublished catalog fixture keeps review, listing and withdrawal as separate steps", async () => {
    const { demo } = require("./fixtures/marketplace-proposal");
    const result = await demo();
    assert.equal(result.fixtureOnly, true);
    assert.deepEqual(result.visibleBeforeDecision, []);
    assert.equal(result.visibleAfterDecision.length, 1);
    const [entry] = result.visibleAfterDecision;
    assert.equal(entry.packageId, result.reviewed.packageId);
    assert.equal(entry.artifactSha256, result.reviewed.artifactSha256);
    assert.equal(entry.path, "entries/fixture.welcome-card/1.0.0/package.json");
    assert.equal(entry.body, undefined);
    assert.deepEqual(result.visibleAfterWithdrawal, []);
    assert.equal(result.installs, 0);
    assert.equal(result.externalPublications, 0);
});

test("fixture catalog refuses unreviewed bytes, a reused version and an unsupported submission", async () => {
    const { localCatalog, fixtureArtifact } = require("./fixtures/marketplace-proposal");
    const catalog = localCatalog();
    const id = "fixture.reviewed-card", bytes = await fixtureArtifact(sampleApp);
    const review = await catalog.review(id, bytes);
    const changed = Buffer.concat([bytes, Buffer.from("\n")]);
    assert.throws(() => catalog.listReviewed(review, changed), { code: "FIXTURE_REVIEW_REQUIRED" });
    assert.throws(() => catalog.listReviewed({ ...review }, bytes), { code: "FIXTURE_REVIEW_REQUIRED" });
    assert.deepEqual(catalog.visible(), []);
    const listed = catalog.listReviewed(review, bytes);
    const otherVersion = await fixtureArtifact({ ...sampleApp, version: "2.0.0" });
    const update = await catalog.review(id, otherVersion);
    catalog.listReviewed(update, otherVersion);
    assert.equal(catalog.visible().length, 2);
    assert.throws(() => catalog.withdraw(id, listed.version, update.artifactSha256), { code: "FIXTURE_CURRENT_ENTRY_REQUIRED" });
    catalog.withdraw(id, listed.version, listed.artifactSha256);
    assert.deepEqual(catalog.visible().map(entry => entry.version), ["2.0.0"]);
    assert.throws(() => catalog.listReviewed(review, bytes), { code: "FIXTURE_REVIEW_REQUIRED" });
    const repeated = await catalog.review(id, bytes);
    assert.throws(() => catalog.listReviewed(repeated, bytes), { code: "FIXTURE_VERSION_OCCUPIED" });
    const unrelated = await fixtureArtifact({ ...sampleApp, id: "fixture.different-package", version: "3.0.0" });
    const stillOther = await catalog.review(id, unrelated);
    assert.throws(() => catalog.listReviewed(stillOther, unrelated), { code: "FIXTURE_CATALOG_ID_OCCUPIED" });
    await assert.rejects(catalog.review(id + "\n", bytes), { code: "FIXTURE_UNSUPPORTED_SUBMISSION" });
    const damaged = JSON.parse(bytes);
    damaged.sha256 = "0".repeat(64);
    await assert.rejects(catalog.review(id, Buffer.from(JSON.stringify(damaged))), { code: "FIXTURE_UNSUPPORTED_SUBMISSION" });
    const malformed = JSON.parse(bytes);
    malformed.payload.definition.source = { format: "unsupported-fixture" };
    await assert.rejects(catalog.review(id, Buffer.from(JSON.stringify(malformed))), { code: "FIXTURE_UNSUPPORTED_SUBMISSION" });
    await assert.rejects(catalog.review(id, Buffer.from(JSON.stringify(sampleWidget))), { code: "FIXTURE_UNSUPPORTED_SUBMISSION" });
    const widget = await fixtureArtifact(sampleWidget);
    assert.equal((await catalog.review("fixture.text-widget", widget)).type, "widget");
});
