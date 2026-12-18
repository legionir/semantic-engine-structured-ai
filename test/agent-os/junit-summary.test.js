"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const summary = import("../../web/public/desktop/junit-summary.mjs");
const dom = import("happy-dom");
const xml = input => new TextEncoder().encode(input);

async function tool() {
    const [{ summarizeJUnit }, { Window }] = await Promise.all([summary, dom]);
    const window = new Window();
    return input => summarizeJUnit(typeof input === "string" ? xml(input) : input, new window.DOMParser());
}

test("counts only actual JUnit test case records, not report output or timings", async () => {
    const count = await tool();
    const result = count(`<?xml version="1.0" encoding="UTF-8"?>
      <testsuites tests="5" failures="1" errors="1" skipped="1"><testsuite name="Unit résumé" tests="3" failures="1" errors="0" skipped="1">
        <testcase name="clean"/><testcase name="failure &lt;case&gt;"><failure message="internal fixture">not projected</failure><system-out>do not expose</system-out></testcase>
        <testcase name="not run"><skipped/></testcase></testsuite><testsuite name="Other" tests="2">
        <testcase/><testcase name="error case"><error>not projected</error></testcase></testsuite></testsuites>`);
    assert.deepEqual(result, { passed: 2, failed: 1, errors: 1, skipped: 1, cases: 5,
        details: [{ result: "failed", suite: "Unit résumé", name: "failure <case>" }, { result: "errors", suite: "Other", name: "error case" }], limited: false });
    assert.equal(count('<testsuite name="Empty"><system-out>not a recorded case</system-out></testsuite>').cases, 0);
});

test("rejects non-JUnit data, XML declarations beyond the standard header and unreliable totals", async () => {
    const count = await tool();
    const bad = ["<not-junit/>", '<testsuite xmlns="urn:other"><testcase/></testsuite>', '<testsuite tests="2"><testcase/></testsuite>',
        '<testsuite><testcase><skipped/><failure/></testcase></testsuite>', '<testsuite><successfulcase/></testsuite>',
        '<testsuites><testcase/></testsuites>', '<testsuite><testcase><unknown/></testcase></testsuite>',
        '<!DOCTYPE testsuite><testsuite/>', '<?fixture ordinary?><testsuite/>', Uint8Array.from([0xf0, 0xff])];
    for (const input of bad) assert.throws(() => count(input), { code: "JUNIT_INVALID" });
});

test("caps retained failure names, validates all counts, and refuses excessive size and nesting", async () => {
    const count = await tool();
    const report = count(`<testsuite tests="24" failures="24">${'<testcase name="' + 'x'.repeat(150) + '"><failure/></testcase>'}${'<testcase><failure/></testcase>'.repeat(23)}</testsuite>`);
    assert.equal(report.failed, 24);
    assert.equal(report.details.length, 20);
    assert.equal(report.details[0].name.length, 120);
    assert.equal(report.limited, true);
    assert.throws(() => count(new Uint8Array(256 * 1024 + 1)), { code: "JUNIT_INVALID" });
    assert.throws(() => count(`${'<testsuite>'.repeat(13)}${'</testsuite>'.repeat(13)}`), { code: "JUNIT_INVALID" });
    assert.throws(() => count(`<testsuite>${'<testcase/>'.repeat(2501)}</testsuite>`), { code: "JUNIT_INVALID" });
});
