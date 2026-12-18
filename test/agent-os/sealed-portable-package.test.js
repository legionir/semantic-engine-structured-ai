"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { register } = require("../../agent/os/Catalog");
const { previewExport, exportPackage, inspectPackage } = require("../../agent/os/PortablePackage");
const [example, , widget] = require("../../docs/agent-os/package-manifest-v1-examples.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-portable-package.js");
const linux = { skip: process.platform !== "linux" && "The encrypted package workflow is currently local Linux only" };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function fixture(t, manifest = example) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-sealed-package café-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const catalog = path.join(root, "catalog");
    const { id, version, type } = manifest;
    register(catalog, manifest, { actor: "fixture", correlationId: "sealed-package-static-fixture" });
    const file = path.join(root, "source.agent-os-package.json");
    const sealed = path.join(root, "sealed.agent-os-package.aosenc");
    const restored = path.join(root, "new.agent-os-package.json");
    const prepare = await previewExport(catalog, id, version);
    await exportPackage(catalog, id, version, file, prepare.sha256);
    const key = randomBytes(32);
    t.after(() => key.fill(0));
    const run = (command, args, input) => {
        const result = spawnSync(process.execPath, [cli, command, ...args], { cwd: root, encoding: "utf8", input, timeout: 5000, env: { ...process.env, AGENT_ENV_FILE: "none" } });
        assert.ifError(result.error);
        assert.equal(result.signal, null);
        return result;
    };
    const good = result => { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
    const refuse = (result, code) => {
        assert.equal(result.status, 1, result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, new RegExp(`^OS_PACKAGE_SEAL_${code}:`));
    };
    return { root, file, sealed, restored, catalog, key, run, good, refuse, profile: { packageId: id, version, type } };
}

for (const manifest of [example, widget]) {
    test(`authenticated offline ${manifest.type} recovery is exact, private and never registers a package`, linux, async t => {
        const f = await fixture(t, manifest);
        const { file, sealed, restored, key, run, good, refuse, profile } = f;
        const source = fs.readFileSync(file);
        const catalogFile = path.join(f.catalog, "catalog.json");
        const catalogBefore = fs.readFileSync(catalogFile);
        const reviewed = good(run("preview-seal", [file]));
        assert.deepEqual(reviewed, { ...profile, packageSha256: hash(source), activation: "none" });
        refuse(run("seal", [file, sealed, "--expect-sha256", "0".repeat(64), "--key-stdin"], key), "REVIEW");
        assert(!fs.existsSync(sealed));
        const args = [file, sealed, "--expect-sha256", reviewed.packageSha256, "--key-stdin"];
        const summary = good(run("seal", args, key));
        const encrypted = fs.readFileSync(sealed);
        assert.equal(fs.statSync(sealed).mode & 0o777, 0o600);
        assert(!encrypted.includes(Buffer.from(manifest.view.body)));
        assert(!encrypted.includes(key));
        assert.equal(summary.ciphertextSha256, hash(encrypted));
        assert.deepEqual(good(run("verify-sealed", [sealed, "--key-stdin"], key)), summary);
        refuse(run("seal", args, key), "EXISTS");
        assert.deepEqual(fs.readFileSync(sealed), encrypted);
        const other = path.join(f.root, "another.agent-os-package.aosenc");
        const second = good(run("seal", [file, other, "--expect-sha256", reviewed.packageSha256, "--key-stdin"], key));
        assert.notEqual(second.ciphertextSha256, summary.ciphertextSha256);
        refuse(run("unseal", [other, restored, "--expect-sha256", summary.ciphertextSha256, "--key-stdin"], key), "REVIEW");
        assert(!fs.existsSync(restored));
        const recovery = [sealed, restored, "--expect-sha256", summary.ciphertextSha256, "--key-stdin"];
        assert.deepEqual(good(run("unseal", recovery, key)), summary);
        assert.equal(fs.statSync(restored).mode & 0o777, 0o600);
        assert.deepEqual(fs.readFileSync(restored), source);
        assert.deepEqual((await inspectPackage(restored)).definition, (await inspectPackage(file)).definition);
        refuse(run("unseal", recovery, key), "EXISTS");
        assert.deepEqual(fs.readFileSync(file), source);
        assert.deepEqual(fs.readFileSync(catalogFile), catalogBefore);
    });
}

test("invalid sources, wrong keys and changed sealed bytes do not produce a plaintext copy", linux, async t => {
    const f = await fixture(t);
    const { file, sealed, restored, key, run, good, refuse } = f;
    const original = fs.readFileSync(file);
    const preview = good(run("preview-seal", [file]));
    fs.appendFileSync(file, "\n");
    refuse(run("seal", [file, sealed, "--expect-sha256", preview.packageSha256, "--key-stdin"], key), "REVIEW");
    assert(!fs.existsSync(sealed));
    const payload = JSON.parse(original).payload;
    const withGrant = { ...payload, grants: [{ kind: "synthetic" }] };
    fs.writeFileSync(file, JSON.stringify({ payload: withGrant, sha256: hash(JSON.stringify(withGrant)) }));
    refuse(run("preview-seal", [file]), "INVALID");
    fs.writeFileSync(file, original);
    const alias = path.join(f.root, "linked.agent-os-package.json");
    fs.symlinkSync(file, alias);
    refuse(run("preview-seal", [alias]), "INVALID");
    fs.unlinkSync(alias);
    fs.linkSync(file, alias);
    refuse(run("preview-seal", [file]), "INVALID");
    fs.unlinkSync(alias);
    fs.chmodSync(file, 0o644);
    refuse(run("preview-seal", [file]), "INVALID");
    fs.chmodSync(file, 0o600);
    const seal = [file, sealed, "--expect-sha256", preview.packageSha256, "--key-stdin"];
    refuse(run("seal", seal, Buffer.alloc(31)), "KEY");
    assert(!fs.existsSync(sealed));
    const { ciphertextSha256 } = good(run("seal", seal, key));
    const args = [sealed, restored, "--expect-sha256", ciphertextSha256, "--key-stdin"];
    const wrongKey = randomBytes(32);
    try { refuse(run("unseal", args, wrongKey), "SEALED_INVALID"); }
    finally { wrongKey.fill(0); }
    const encrypted = fs.readFileSync(sealed);
    encrypted[encrypted.length - 1] ^= 1;
    fs.writeFileSync(sealed, encrypted);
    refuse(run("unseal", args, key), "SEALED_INVALID");
    assert(!fs.existsSync(restored));
    assert(!fs.readdirSync(f.root).some(item => item.endsWith(".tmp")));
    assert.deepEqual(fs.readFileSync(file), original);
});
