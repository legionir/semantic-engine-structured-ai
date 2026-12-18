"use strict";

// Test the distribution's own local operator CLI with a separate synthetic
// source catalog. This fixture never enables or executes a restored package.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");

function restoreFixture({ distribution, root, store, cwd, env, card }) {
    const packedCatalog = path.join(distribution, "bin/agent-os-catalog.js");
    const packedPortability = path.join(distribution, "bin/agent-os-portable-package.js");
    const source = path.join(root, "portability source");
    const sibling = path.join(root, "different restore destination");
    fs.mkdirSync(sibling, { mode: 0o700 });
    const manifest = { ...card, id: "fixture.packed-portability", name: "Synthetic portable card",
        view: { ...card.view, body: "Only this source card: café fixture" } };
    const omitted = { ...manifest, id: "fixture.not-in-backup", view: { ...card.view, body: "Must not be copied" } };
    const cmd = (script, args, errorPattern, input) => {
        const result = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8", timeout: 8000, windowsHide: true, input });
        assert.ifError(result.error);
        if (errorPattern) {
            assert.equal(result.status, 1);
            assert.equal(result.stdout, "");
            assert.match(result.stderr, errorPattern);
        } else {
            assert.equal(result.status, 0, result.stderr);
            return JSON.parse(result.stdout);
        }
    };
    for (const [index, sample] of [manifest, omitted].entries()) {
        const file = path.join(root, `portability input ${index}.json`);
        fs.writeFileSync(file, JSON.stringify(sample), { mode: 0o600 });
        cmd(packedCatalog, [source, "register", file]);
    }
    const sourceFile = path.join(source, "catalog.json");
    const sourceBefore = fs.readFileSync(sourceFile);
    const targetFile = path.join(store, "catalog.json");
    const targetBefore = fs.readFileSync(targetFile);
    const catalogArchive = path.join(root, "reviewed snapshot.agent-os-backup.json");
    const restoreParent = path.join(root, "fresh catalog restores");
    fs.mkdirSync(restoreParent, { mode: 0o700 });
    cmd(packedCatalog, [source, "backup", catalogArchive]);
    const first = cmd(packedCatalog, [source, "verify-backup", catalogArchive]);
    assert.equal(first.fileSha256, createHash("sha256").update(fs.readFileSync(catalogArchive)).digest("hex"));
    fs.appendFileSync(catalogArchive, " ");
    const attempt = [restoreParent, "restore", catalogArchive, "--expect-file-sha256"];
    cmd(packedCatalog, [...attempt, first.fileSha256], /^OS_BACKUP_REVIEW:/);
    assert.deepEqual(fs.readdirSync(restoreParent), []);
    const current = cmd(packedCatalog, [source, "verify-backup", catalogArchive]);
    assert.equal(current.checksum, first.checksum);
    const restoredCatalog = cmd(packedCatalog, [...attempt, current.fileSha256]);
    assert.equal(path.dirname(restoredCatalog.root), restoreParent);
    assert.deepEqual(fs.readFileSync(path.join(restoredCatalog.root, "catalog.json")), sourceBefore);
    console.log("Packed reviewed plaintext restore refused a changed file and restored only the exactly re-verified snapshot to a fresh directory.");
    const archive = path.join(root, "reviewed item.agent-os-package.json");
    const preview = cmd(packedPortability, ["preview-export", source, manifest.id, manifest.version]);
    const definition = { id: manifest.id, name: manifest.name, version: manifest.version, type: manifest.type,
        body: manifest.view.body, maxViewBytes: null };
    assert.deepEqual(preview.definition, definition);
    assert.equal(fs.existsSync(archive), false);
    cmd(packedPortability, ["export", source, manifest.id, manifest.version, archive, "--expect-sha256", preview.sha256]);
    const original = fs.readFileSync(archive);
    const payload = { schemaVersion: 1, format: "agent-os-static-package", definition };
    const { sha256 } = JSON.parse(original);
    assert.deepEqual(JSON.parse(original), { sha256, payload });
    assert.equal(sha256, createHash("sha256").update(JSON.stringify(payload)).digest("hex"));
    assert.equal(sha256, preview.sha256);
    assert.deepEqual(cmd(packedPortability, ["inspect", archive]).definition, definition);
    if (process.platform === "linux") {
        const encrypted = path.join(root, "reviewed item.agent-os-package.aosenc");
        const recovered = path.join(root, "private copy.agent-os-package.json");
        const key = randomBytes(32);
        try {
            const exact = cmd(packedPortability, ["preview-seal", archive]);
            assert.equal(exact.packageSha256, createHash("sha256").update(original).digest("hex"));
            const review = cmd(packedPortability, ["seal", archive, encrypted, "--expect-sha256", exact.packageSha256, "--key-stdin"], undefined, key);
            assert.deepEqual(cmd(packedPortability, ["verify-sealed", encrypted, "--key-stdin"], undefined, key), review);
            assert(!fs.readFileSync(encrypted).includes(Buffer.from(definition.body)));
            assert.deepEqual(cmd(packedPortability, ["unseal", encrypted, recovered, "--expect-sha256", review.ciphertextSha256, "--key-stdin"], undefined, key), review);
            assert.deepEqual(fs.readFileSync(recovered), original);
            assert.deepEqual(fs.readFileSync(targetFile), targetBefore);
            console.log("Packed Linux sealed one static package and recovered exact bytes to a new file without catalog changes.");
        } finally { key.fill(0); }
    }
    const changed = path.join(root, "changed item.agent-os-package.json");
    fs.writeFileSync(changed, JSON.stringify({ sha256, payload: { ...payload, definition: { ...definition, body: "changed fixture" } } }), { mode: 0o600 });
    cmd(packedPortability, ["preview-restore", changed, sibling], /OS_PORTABLE_INVALID/);
    assert.deepEqual(fs.readdirSync(sibling), []);
    const plan = cmd(packedPortability, ["preview-restore", archive, store]);
    assert.equal(plan.restoreAs, "disabled");
    assert.equal(plan.destination, fs.realpathSync(store));
    assert.deepEqual(plan.definition, definition);
    assert.deepEqual(fs.readFileSync(targetFile), targetBefore);
    cmd(packedPortability, ["restore-disabled", archive, sibling, "--expect-review", plan.reviewSha256], /OS_PORTABLE_REVIEW/);
    assert.deepEqual(fs.readdirSync(sibling), []);
    assert.deepEqual(fs.readFileSync(targetFile), targetBefore);
    const reformatted = path.join(root, "reformatted item.agent-os-package.json");
    fs.writeFileSync(reformatted, JSON.stringify(JSON.parse(original), null, 4) + "\n", { mode: 0o600 });
    const alternate = cmd(packedPortability, ["inspect", reformatted]);
    assert.equal(alternate.sha256, plan.sha256);
    assert.notEqual(alternate.fileSha256, plan.fileSha256);
    cmd(packedPortability, ["restore-disabled", reformatted, store, "--expect-review", plan.reviewSha256], /OS_PORTABLE_REVIEW/);
    assert.deepEqual(fs.readFileSync(targetFile), targetBefore);
    const restored = cmd(packedPortability, ["restore-disabled", archive, store, "--expect-review", plan.reviewSha256]);
    assert.equal(restored.activation, "restored-disabled");
    const targetAfter = fs.readFileSync(targetFile);
    const next = JSON.parse(targetAfter), prior = JSON.parse(targetBefore);
    assert.deepEqual(next.packages.filter(row => row.active.id !== manifest.id), prior.packages);
    const imported = next.packages.find(row => row.active.id === manifest.id);
    assert.deepEqual(imported, { active: { ...manifest, lifecycle: { mode: "operator-managed", autoStart: false } }, previous: null, enabled: false });
    assert.deepEqual(next.events.slice(0, -1), prior.events);
    assert.equal(next.events.length, prior.events.length + 1);
    assert.equal(next.events.at(-1).name, "os.package.registered.v1");
    assert.equal(next.events.at(-1).actor, "local-operator");
    assert.equal(next.events.at(-1).payload.packageId, manifest.id);
    cmd(packedPortability, ["restore-disabled", archive, store, "--expect-review", plan.reviewSha256], /OS_PORTABLE_OCCUPIED/);
    assert.deepEqual(fs.readFileSync(targetFile), targetAfter);
    assert.deepEqual(fs.readFileSync(sourceFile), sourceBefore);
    assert.deepEqual(fs.readFileSync(archive), original);
    return { id: manifest.id, name: manifest.name, version: manifest.version, withheldBody: manifest.view.body, omitted: omitted.id };
}

module.exports = { restoreFixture };
