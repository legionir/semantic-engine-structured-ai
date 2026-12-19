"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { reviewedArchive, windowsShimArguments, dependencyVersions } = require("../../ci/agent-os-windows-prefix");

const sha = "a".repeat(40);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("Windows-prefix preparation refuses unreviewed archive bytes before npm", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "windows-prefix-review-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const first = "synthetic reviewed file";
    const file = path.join(root, "reviewed.tgz");
    fs.writeFileSync(file, first);
    assert.equal(reviewedArchive(file, sha, hash(first)).toString("utf8"), first);
    for (const [input, candidateSha, digest] of [[file, sha, "invalid"], [file, "wrong", hash(first)], [root, sha, hash(first)]]) {
        assert.throws(() => reviewedArchive(input, candidateSha, digest));
    }
    fs.writeFileSync(file, "changed synthetic data");
    assert.throws(() => reviewedArchive(file, sha, hash(first)), /does not match/);
    const fd = fs.openSync(file, "w");
    try { fs.ftruncateSync(fd, 32 * 1024 * 1024 + 1); }
    finally { fs.closeSync(fd); }
    assert.throws(() => reviewedArchive(file, sha, hash(first)), /bounded regular archive/);
});

test("the only Windows shell call names an exact agent.cmd with fixed version argument", () => {
    const shim = "C:\\Private folder caf\u00e9 \u6771\u4eac\\agent.cmd";
    assert.deepEqual(windowsShimArguments(shim), ["/d", "/v:off", "/s", "/c", `""${shim}" --version"`]);
    for (const refused of ["agent.cmd", "C:agent.cmd", "\\\\remote\\share\\agent.cmd", "C:\\room\\npm.cmd",
        "C:\\quoted\"folder\\agent.cmd", "C:\\folder %x%\\agent.cmd", "C:\\something&else\\agent.cmd", "C:\\line\nbreak\\agent.cmd"]) {
        assert.throws(() => windowsShimArguments(refused));
    }
});

test("release evidence retains dependency names and versions only", () => {
    const installed = { root: { version: "1.2.3", resolved: "synthetic local path", dependencies: { "@sample/child": { version: "0.1.0-beta.2", from: "synthetic config" } } } };
    assert.deepEqual(dependencyVersions(installed), { root: { version: "1.2.3", dependencies: { "@sample/child": { version: "0.1.0-beta.2", dependencies: {} } } } });
    assert.throws(() => dependencyVersions({ item: { version: "file:/synthetic" } }));
});
