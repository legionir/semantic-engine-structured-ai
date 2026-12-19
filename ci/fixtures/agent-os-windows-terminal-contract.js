"use strict";

// Fixture-only native acceptance wire. No untrusted text is interpolated in
// PowerShell input. A result is trustworthy only inside its real PTY test.
const assert = require("node:assert/strict");
const path = require("node:path").win32;
const { createHash } = require("node:crypto");

const nativeDigests = Object.freeze({
    "conpty.node": "ee8f4e6f4dad71939eecfda11de249400e34bfefe4c8b48af13f3b5476f4035b",
    "conpty_console_list.node": "879dd94cfc79f1e263a00077597ae9448a5394b7d193381aaa50d992a1f91090"
});
const flags = Object.freeze(["-NoLogo", "-NoProfile"]);
const noLineEditor = "Remove-Module PSReadLine -ErrorAction SilentlyContinue\r";
const inspect = "[Console]::WriteLine();$h=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($PWD.ProviderPath.ToUpperInvariant())))).Replace('-','').Substring(0,32);[Console]::WriteLine(('FIX'+'TURE_PTY=')+(@($h,$PID,$Host.UI.RawUI.WindowSize.Width,$Host.UI.RawUI.WindowSize.Height,(-not [Console]::IsOutputRedirected),($null -eq $env:AGENT_CONSOLE_TOKEN)) -join '|'))\r";
const mark = "[Console]::WriteLine();[Console]::WriteLine(('FIX'+'TURE_SECOND_LIVE'))\r";
const done = "exit 42\r";
const sha = /^[a-f0-9]{64}(?![\s\S])/;
const local = /^[A-Za-z]:\\[^\x00-\x1f\x7f]*(?![\s\S])/;
const outputLimit = 64 * 1024;

function checkWindows(platform, arch, node, release) {
    assert.equal(platform, "win32", "Run only on the approved native Windows 11 x64 guest, not WSL.");
    assert.equal(arch, "x64");
    assert.match(node, /^v22\.\d+\.\d+$/);
    assert.ok(/^10\.0\.\d+$/.test(release) && Number(release.split(".").at(-1)) >= 22000, "Use the reviewed Windows 11 guest build.");
}

function checkDigest(name, hash) {
    assert.ok(Object.hasOwn(nativeDigests, name) && typeof hash === "string" && sha.test(hash) && hash === nativeDigests[name],
        "The exact locked node-pty prebuild is required; no replacement or fallback.");
}

function cleanLines(text) {
    if (typeof text !== "string" || Buffer.byteLength(text) > outputLimit) return [];
    return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r\n|\r|\n/);
}

function matchedSize(text, { folder, pid, cols, rows }) {
    if (typeof folder !== "string" || !local.test(folder) || ![pid, cols, rows].every(value => Number.isSafeInteger(value) && value > 0)) return false;
    const directory = createHash("sha256").update(path.resolve(folder).toUpperCase()).digest("hex").slice(0, 32).toUpperCase();
    // One short line, below the initial console widths. The shell emits a
    // digest of its actual current directory, not a supplied target path.
    return cleanLines(text).includes(`FIXTURE_PTY=${directory}|${pid}|${cols}|${rows}|True|True`);
}

module.exports = { nativeDigests, flags, noLineEditor, inspect, mark, done, local, outputLimit, checkWindows, checkDigest, cleanLines, matchedSize };
