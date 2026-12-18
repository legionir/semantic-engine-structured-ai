"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { stores } = require("./fixtures/recovery-scenarios");
const { atDataHome } = require("../../agent/os/OwnerDesktop");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

for (const config of [{
    title: "catalog store", tool: "catalog", suffix: "backup", setup(root) { stores.catalog.seed(root); stores.notes.seed(root); },
    exportArgs: (source, file) => [source, "backup", file], verifyArgs: (source, file) => [source, "verify-backup", file],
    restoreArgs: (parent, file) => [parent, "restore", file], restored: result => result.root,
    compare: stores.catalog.read
}, {
    title: "owner layout", tool: "owner-backup", suffix: "owner-backup", setup(root) { stores.owner.seed(atDataHome(root)); },
    exportArgs: (source, file) => ["export", source, file], verifyArgs: (_source, file) => ["verify", file],
    restoreArgs: (parent, file) => ["restore", parent, file], restored: result => result.dataHome,
    compare: root => stores.owner.read(atDataHome(root))
}]) {
    test(`reviewed ${config.title} restore binds the verified bytes before creating a directory`, t => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "reviewed backup café-")));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const source = path.join(root, "source"), parent = path.join(root, "restores"), file = path.join(root, `fixture.agent-os-${config.suffix}.json`);
        fs.mkdirSync(source, { mode: 0o700 });
        fs.mkdirSync(parent, { mode: 0o700 });
        config.setup(source);
        const bin = path.join(__dirname, "../../bin", `agent-os-${config.tool}.js`);
        const invoke = (...args) => {
            const result = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", timeout: 8000 });
            assert.ifError(result.error);
            assert.equal(result.signal, null);
            return result;
        };
        const ok = result => { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
        ok(invoke(...config.exportArgs(source, file)));
        const raw = fs.readFileSync(file);
        const reviewed = ok(invoke(...config.verifyArgs(source, file)));
        assert.equal(reviewed.fileSha256, sha256(raw));
        const restore = config.restoreArgs(parent, file);
        assert.notEqual(invoke(...restore, "--expect-file-sha256", "invalid").status, 0);
        const profile = config.compare(source);
        // Ordinary verification still accepts this representation and the
        // payload checksum is identical. Exact-file review must refuse it.
        fs.writeFileSync(file, Buffer.concat([raw, Buffer.from(" \n")]));
        const reformatted = ok(invoke(...config.verifyArgs(source, file)));
        assert.equal(reformatted.checksum, reviewed.checksum);
        assert.notEqual(reformatted.fileSha256, reviewed.fileSha256);
        for (const digest of [reviewed.checksum, reviewed.fileSha256]) {
            const refused = invoke(...restore, "--expect-file-sha256", digest);
            assert.equal(refused.status, 1);
            assert.equal(refused.stdout, "");
            assert.match(refused.stderr, /^OS_BACKUP_REVIEW:/);
            assert.deepEqual(fs.readdirSync(parent), []);
        }
        const restored = config.restored(ok(invoke(...restore, "--expect-file-sha256", reformatted.fileSha256)));
        assert.equal(path.dirname(restored), parent);
        assert.deepEqual(config.compare(restored), profile);
        assert.deepEqual(config.compare(source), profile);
    });
}
