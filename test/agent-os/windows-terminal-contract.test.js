"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const contract = require("../../ci/fixtures/agent-os-windows-terminal-contract");

const folder = "C:\\fixture\\Project café 東京";
const checked = Object.freeze({ folder, pid: 1234, cols: 96, rows: 36 });
const digest = createHash("sha256").update(folder.toUpperCase()).digest("hex").slice(0, 32).toUpperCase();
const record = `FIXTURE_PTY=${digest}|1234|96|36|True|True`;

test("native Terminal evidence requires the exact approved platform inputs and pinned binary names/digests", () => {
    assert.doesNotThrow(() => contract.checkWindows("win32", "x64", "v22.24.0", "10.0.26100"));
    for (const variant of [["linux", "x64", "v22.24.0", "10.0.26100"], ["win32", "arm64", "v22.24.0", "10.0.26100"],
        ["win32", "x64", "v20.20.0", "10.0.26100"], ["win32", "x64", "v22.24.0", "10.0.19045"]]) {
        assert.throws(() => contract.checkWindows(...variant));
    }
    for (const [name, digest] of Object.entries(contract.nativeDigests)) {
        assert.doesNotThrow(() => contract.checkDigest(name, digest));
        assert.throws(() => contract.checkDigest(name, "0".repeat(64)));
        assert.throws(() => contract.checkDigest(name, `${digest}\n`));
        assert.throws(() => contract.checkDigest(`build/${name}`, digest));
    }
    assert.deepEqual(contract.flags, ["-NoLogo", "-NoProfile"]);
    assert.equal(contract.done, "exit 42\r");
    assert.ok(!contract.inspect.includes(folder));
    assert.ok(!contract.inspect.includes("FIXTURE_PTY="), "echoed shell input cannot appear as the evidence marker");
});

test("a bounded exact ConPTY result survives ANSI styles, but not prompt text, wrong scope or poisoned evidence", () => {
    assert.ok(contract.matchedSize(`\x1b]0;Fixture\x07prompt\r\n\x1b[?25l${record}\x1b[?25h\r\n`, checked));
    for (const result of [`prompt ${record}`, `${record} suffix`, record.replace("1234", "1235"), record.replace("96", "79"),
        record.replace("True|True", "True|False"), record.replace("True|True", "False|True"), record.replace(digest, "0".repeat(32)),
        `${" ".repeat(contract.outputLimit)}\r\n${record}`]) assert.equal(contract.matchedSize(result, checked), false);
    assert.equal(contract.matchedSize(record, { ...checked, folder: "C:\\different" }), false);
    assert.equal(contract.matchedSize(record, { ...checked, folder: "\\\\host\\sensitive" }), false);
});

test("manual script never starts without the exact guest-operator arguments", () => {
    const script = path.resolve(__dirname, "../../ci/agent-os-windows-terminal-smoke.js");
    const result = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 5000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /precheck.+No report issued/);
});
