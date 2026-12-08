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
