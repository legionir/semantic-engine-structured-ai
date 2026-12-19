"use strict";

// QA-006 syntax/provenance aid for the two separately produced portable
// process reports. A JSON file is never platform or operator attestation.
const assert = require("node:assert/strict");
const fs = require("node:fs");

const { checks, excluded, modes } = require("./fixtures/agent-os-portable-report");
const keys = ["schemaVersion", "testedSha", "platform", "arch", "osRelease", "osVersion", "node", "passed", "stopMode", "notExercised"];
const maxReport = 64 * 1024;

function portableReport(report, expectedSha, platform) {
    assert.ok(report && Object.getPrototypeOf(report) === Object.prototype &&
        Object.keys(report).length === keys.length && keys.every(key => Object.hasOwn(report, key)), "Expect an exact portable process report.");
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.testedSha, expectedSha);
    assert.equal(report.platform, platform);
    assert.ok(["x64", "arm64"].includes(report.arch));
    assert.match(report.node, /^v22\.[0-9]+\.[0-9]+$/);
    assert.match(report.osRelease, /^[A-Za-z0-9.+_-]{1,100}$/);
    assert.equal(typeof report.osVersion, "string");
    assert.ok(report.osVersion.length > 0 && report.osVersion.length <= 200);
    assert.deepEqual(report.passed, checks);
    assert.deepEqual(report.notExercised, excluded);
    assert.equal(report.stopMode, modes[platform]);
    // Deliberately omit OS labels containing unverified host/build strings.
    return { platform, arch: report.arch, node: report.node, kernelRelease: report.osRelease, stopMode: report.stopMode };
}

function comparePortableReports(expectedSha, linux, windows) {
    assert.ok(typeof expectedSha === "string" && /^[a-f0-9]{40}(?![\s\S])/.test(expectedSha), "Provide the independently reviewed full source SHA.");
    const targets = [portableReport(linux, expectedSha, "linux"), portableReport(windows, expectedSha, "win32")];
    return { schemaVersion: 1, testedSha: expectedSha, evidenceKind: "matching-portable-process-report-format-only", targets,
        eachReportLists: [...checks], notExercised: [...excluded],
        releaseDecision: "pending-authenticated-target-evidence-and-separate-release-gates" };
}

function read(file) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const info = fs.fstatSync(fd);
        assert.ok(info.isFile() && info.size > 0 && info.size <= maxReport);
        const buf = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < buf.length) {
            const count = fs.readSync(fd, buf, length, buf.length - length);
            if (!count) break;
            length += count;
        }
        assert.equal(length, info.size);
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, length)));
    } finally { fs.closeSync(fd); }
}

if (require.main === module) {
    try {
        const [expectedSha, linux, windows, ...extra] = process.argv.slice(2);
        assert.ok(linux && windows && !extra.length, "Usage: node ci/agent-os-compare-platform-evidence.js FULL_SOURCE_SHA LINUX_REPORT WINDOWS_REPORT");
        console.log(JSON.stringify(comparePortableReports(expectedSha, read(linux), read(windows)), null, 2));
    } catch { console.error("Reports are missing, incomplete, from different targets or source, or not in the exact portable process format."); process.exitCode = 1; }
}

module.exports = { comparePortableReports };
