"use strict";

// Fixture inspection only. The caller owns a private synthetic tree and
// runs this reader when no fixture writer is active. No operational schema,
// filesystem fence, supported restore format, or publication authority.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");

function inspect(root) {
    const folders = ["alpha", "beta"];
    assert.notEqual(process.getuid, undefined);
    function dir(relative, entries) {
        const child = path.join(root, relative);
        const entry = fs.lstatSync(child, { bigint: true });
        assert.ok(entry.isDirectory());
        assert.equal(entry.mode & 0o7777n, 0o700n);
        assert.equal(entry.uid, BigInt(process.getuid()));
        assert.deepEqual(fs.readdirSync(child).sort(), [...entries].sort());
        // The top directory's ctime changes when the directory is moved.
        const stamps = [entry.dev, entry.ino, entry.birthtimeNs, relative ? entry.ctimeNs : 0n];
        return stamps.map(String);
    }
    function member(relative) {
        const fd = fs.openSync(path.join(root, relative), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const entry = fs.fstatSync(fd, { bigint: true });
            assert.ok(entry.isFile());
            assert.equal(entry.nlink, 1n);
            assert.equal(entry.uid, BigInt(process.getuid()));
            assert.equal(entry.mode & 0o7777n, 0o600n);
            assert.ok(entry.size > 0n && entry.size < 1024n);
            const bytes = Buffer.alloc(1024);
            const length = fs.readSync(fd, bytes);
            assert.equal(BigInt(length), entry.size);
            return [entry.dev, entry.ino, entry.birthtimeNs, entry.ctimeNs].map(String)
                .concat(createHash("sha256").update(bytes.subarray(0, length)).digest("hex"));
        } finally { fs.closeSync(fd); }
    }
    const layout = [dir("", ["core", "managed"]), dir("core", ["settings-overrides.json"]), member("core/settings-overrides.json"), dir("managed", folders)];
    for (const name of folders) {
        const rel = `managed/${name}`;
        layout.push(dir(rel, ["agent", "files"]), dir(`${rel}/files`, []), dir(`${rel}/agent`, ["project.json"]), member(`${rel}/agent/project.json`));
    }
    return layout;
}

if (require.main === module) {
    const [root, expected] = process.argv.slice(2);
    try {
        const held = JSON.parse(expected);
        assert.equal(root, held.finalDirectory);
        assert.equal(root, fs.realpathSync(root));
        assert.deepEqual(inspect(root), held.snapshot);
        console.log("fixture-generation-matches");
    } catch {
        // No filesystem paths, raw bytes, identity details or expected proof
        // should appear in the report for a refused fixture observation.
        console.error("fixture-generation-refused");
        process.exitCode = 1;
    }
}
module.exports = { inspect };
