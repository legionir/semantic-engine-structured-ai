"use strict";

/*
|--------------------------------------------------------------------------
| False-green detection for test commands (RT-19)
|--------------------------------------------------------------------------
|
| terminal_exec attaches test_report to a test command's result: a crash,
| a run of 2 of 9 planned tests, and a non-zero exit are each "fail",
| whatever the exit code says; a real green node --test run is "pass".
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "test-report-"));
process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";

const ROOT = path.resolve(__dirname, "..", "..");
const TestReport = require(path.join(ROOT, "agent", "tools", "process", "TestReport.js"));
const Foreground = require(path.join(ROOT, "agent", "tools", "process", "ForegroundCommand.js"));


function report(text, outcome = {}) {
    const tally = TestReport.createTally();
    /* split mid-line on purpose: lines are reassembled per stream */
    for (let index = 0; index < text.length; index += 7) tally.push(text.slice(index, index + 7));
    return tally.finish({ exitCode: 0, command: "node --test", ...outcome });
}


function write(name, body) {
    fs.writeFileSync(path.join(WORKSPACE, name), body);
}


test("test commands are recognised; other commands are not", () => {
    for (const command of ["npm test", "npm run test", "node --test", "node test/a.test.js", "npx jest", "pytest -q", "go test ./...", "cd x; yarn test"]) {
        assert.equal(TestReport.isTestCommand(command), true, command);
    }
    for (const command of ["npm install", "node server.js", "ls test", "git status", "cat latest.txt"]) {
        assert.equal(TestReport.isTestCommand(command), false, command);
    }
});


test("TAP: 2 of 9 planned is a fail even with exit 0", () => {
    const out = report("TAP version 13\nok 1 - a\nok 2 - b\n1..9\n");
    assert.equal(out.verdict, "fail");
    assert.equal(out.planned, 9);
    assert.equal(out.executed, 2);
    assert.ok(out.reasons.some(reason => /ran 2 of 9 planned/.test(reason)), out.reasons.join("; "));
});


test("TAP cut before its plan is a crash and a fail", () => {
    const out = report("TAP version 13\nok 1 - a\nok 2 - b\n");
    assert.equal(out.verdict, "fail");
    assert.equal(out.crashed, true);
    assert.ok(out.reasons.some(reason => /without its plan/.test(reason)));
});


test("a non-zero exit with no failing test is a crash; a non-zero exit is always a fail", () => {
    const crash = report("# tests 3\n# pass 3\n# fail 0\n", { exitCode: 1 });
    assert.equal(crash.verdict, "fail");
    assert.equal(crash.crashed, true);
    assert.ok(crash.reasons.some(reason => /crashed/.test(reason)));

    const failing = report("ℹ tests 4\nℹ pass 3\nℹ fail 1\n", { exitCode: 1 });
    assert.equal(failing.verdict, "fail");
    assert.equal(failing.failed, 1);
    assert.equal(failing.crashed, undefined);
});


test("node --test summary, jest, mocha and the N/M passed line are read", () => {
    assert.equal(report("# tests 5\n# pass 5\n# fail 0\n# cancelled 0\n").verdict, "pass");
    assert.equal(report("# tests 5\n# pass 4\n# fail 0\n# cancelled 1\n").verdict, "fail");
    assert.equal(report("# tests 0\n# pass 0\n# fail 0\n").verdict, "fail", "no tests ran");
    assert.equal(report("Tests:       1 failed, 2 passed, 3 total\n", { command: "npx jest" }).verdict, "fail");
    assert.equal(report("Tests:       3 passed, 3 total\n", { command: "npx jest" }).verdict, "pass");
    assert.equal(report("  4 passing (12ms)\n  1 failing\n", { command: "npx mocha" }).verdict, "fail");
    assert.equal(report("13/13 passed in 20.5s\n", { command: "node ci/run-tests.js test" }).verdict, "pass");
    assert.equal(report("2/9 passed\n", { command: "npm test" }).verdict, "fail");

    const silent = report("done\n", { command: "npm test" });
    assert.equal(silent.verdict, "unknown");
    assert.match(silent.reasons.join(" "), /do not report this run as passing/);
});


test("TAP directives fill the plan without counting as executed tests", () => {
    const empty = report("TAP version 13\n1..2\nok 1 - a # SKIP disabled\nnot ok 2 - b # TODO later\n");
    assert.equal(empty.verdict, "fail");
    assert.equal(empty.planned, 2);
    assert.equal(empty.executed, 0);
    assert.equal(empty.skipped, 1);
    assert.equal(empty.todo, 1);
    assert.equal(empty.failed, 0);
    assert.deepEqual(empty.reasons, ["no tests ran"]);

    const mixed = report("TAP version 13\nok 1 - a # skip disabled\nok 2 - b\n1..2\n");
    assert.equal(mixed.verdict, "pass");
    assert.equal(mixed.executed, 1);
    assert.equal(mixed.tests, 2);
    assert.equal(report("TAP version 13\n1..0 # SKIP nothing to run\n").verdict, "fail");
    assert.equal(report("TAP version 13\nok 1 - a\n1..1\nBail out!\n").verdict, "fail");
});


test("skip-only or incomplete summaries are not passing", () => {
    for (const text of [
        "ℹ tests 2\nℹ pass 0\nℹ skipped 1\nℹ todo 1\n",
        "Tests: 2 skipped, 2 total\n",
        "  2 pending\n",
        "0/0 passed\n"
    ]) {
        const result = report(text);
        assert.equal(result.verdict, "fail", text);
        assert.equal(result.executed, 0, text);
        assert.match(result.reasons.join(" "), /no tests ran/);
    }
    assert.equal(report("# tests 2\n# pass 1\n").verdict, "fail");
});


test("an oversized split line is discarded without splicing streams or reading its suffix", () => {
    const tally = TestReport.createTally();
    tally.push("TAP version 13\n");
    tally.push("ok 1 - " + "x".repeat(64 * 1024));
    for (let chunk = 0; chunk < 30; chunk++) tally.push("x".repeat(8192));
    tally.push("# harmless ending\n1..1\nok 1 - short\n");
    tally.push("diagnostic\n", "stderr");
    const out = tally.finish({ exitCode: 0, command: "node --test" });
    assert.equal(out.verdict, "fail");
    assert.equal(out.executed, 1);
    assert.match(out.reasons.join(" "), /parser limit/);
});


test("terminal_exec: a real green node --test run is pass; other commands carry no report", async () => {
    write("green.test.js", "const test = require('node:test'); test('a', () => {}); test('b', () => {});\n");
    const result = await Foreground.terminal_exec({ command: "node --test --test-reporter=tap green.test.js" }, undefined);
    assert.equal(result.exit_code, 0, result.stderr);
    assert.equal(result.test_report.verdict, "pass", JSON.stringify(result.test_report));
    assert.equal(result.test_report.passed, 2);

    const plain = await Foreground.terminal_exec({ command: "node -e \"console.log('hi')\"" }, undefined);
    assert.equal(plain.test_report, undefined);
});


test("terminal_exec: a failing node --test run and a false-green 2 of 9 are fail", async () => {
    write("red.test.js", "const test = require('node:test'); test('a', () => {}); test('b', () => { throw new Error('boom'); });\n");
    const red = await Foreground.terminal_exec({ command: "node --test --test-reporter=tap red.test.js" }, undefined);
    assert.notEqual(red.exit_code, 0);
    assert.equal(red.test_report.verdict, "fail");
    assert.equal(red.test_report.failed, 1);

    /* a hand-rolled runner that prints a 9-test plan, runs 2 and exits 0 */
    write("partial.test.js", "console.log('TAP version 13'); console.log('1..9'); console.log('ok 1 - a'); console.log('ok 2 - b'); process.exit(0);\n");
    const partial = await Foreground.terminal_exec({ command: "node partial.test.js" }, undefined);
    assert.equal(partial.exit_code, 0);
    assert.equal(partial.success, true, "the command itself succeeded");
    assert.equal(partial.test_report.verdict, "fail", JSON.stringify(partial.test_report));
    assert.match(partial.test_report.reasons.join(" "), /ran 2 of 9 planned/);
});
