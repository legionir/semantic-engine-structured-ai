"use strict";

/*
|--------------------------------------------------------------------------
| Test report: a verdict on a test command's output (RT-19)
|--------------------------------------------------------------------------
|
| An exit code of 0 is not a green test run: a runner that crashed after
| two of nine tests, a TAP stream cut short, or "0 tests" can all exit 0.
| terminal_exec feeds a test command's output through a tally while it
| streams (the result keeps only its tail, so counting afterwards would
| miss the start), and attaches the verdict as result.test_report:
|
|   { verdict: "pass" | "fail" | "unknown", reasons: [...],
|     tests, passed, failed, cancelled, skipped, todo,
|     planned, executed, crashed, exit_code }
|
| Read: node --test (TAP and spec reporters), any TAP producer (top-level
| "ok"/"not ok" lines against the "1..N" plan), jest, mocha and the
| "N/M passed" line of this repository's own runners. "fail" means the
| run must not be reported as green, whatever the exit code; "unknown"
| means a test command left no summary to judge by.
|--------------------------------------------------------------------------
*/

const TEST_COMMAND =
    /(^|[\s;&|(])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|node\s+(?:--test\b|\S*\.test\.[cm]?[jt]s\b)|(?:npx\s+)?(?:jest|vitest|mocha|tap|ava)\b|pytest\b|go\s+test\b|cargo\s+test\b)/;

/* "# pass 2" (TAP) and "ℹ pass 2" (spec reporter) */
const SUMMARY = /^(?:#|ℹ)\s*(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/;
const PLAN = /^1\.\.(\d+)\b/;
const TOP_RESULT = /^(not ok|ok)\b(?:\s+\d+)?/;
const JEST = /^Tests:\s+(.*\btotal)\s*$/;
const MOCHA = /^\s*(\d+)\s+(passing|failing|pending)\b/;
const RATIO = /^\s*(\d+)\/(\d+)\s+passed\b/;


function isTestCommand(command) {

    return TEST_COMMAND.test(String(command || ""));
}


function createTally() {

    const seen = {
        summary: {},
        plan: null,
        top: { ok: 0, notOk: 0 },
        jest: null,
        mocha: {},
        ratio: null,
        tap: false
    };
    /* a partial line waits per stream, so stdout and stderr never splice */
    const carry = {};

    const line = raw => {

        const text = raw.replace(/\r$/, "").replace(/\x1b\[[0-9;]*m/g, "");
        let match;

        if (/^TAP version \d+/.test(text)) seen.tap = true;

        if ((match = SUMMARY.exec(text))) {
            seen.summary[match[1]] = Number(match[2]);
            return;
        }

        if ((match = PLAN.exec(text))) {
            seen.plan = Number(match[1]);
            seen.tap = true;
            return;
        }

        if ((match = TOP_RESULT.exec(text))) {
            if (match[1] === "ok") seen.top.ok++;
            else seen.top.notOk++;
            return;
        }

        if ((match = JEST.exec(text))) {
            const counts = {};
            for (const part of match[1].split(",")) {
                const pair = /(\d+)\s+(\w+)/.exec(part.trim());
                if (pair) counts[pair[2]] = Number(pair[1]);
            }
            seen.jest = counts;
            return;
        }

        if ((match = MOCHA.exec(text))) {
            seen.mocha[match[2]] = Number(match[1]);
            return;
        }

        if ((match = RATIO.exec(text))) {
            seen.ratio = { passed: Number(match[1]), total: Number(match[2]) };
        }
    };

    return {

        push(chunk, stream = "stdout") {
            const text = (carry[stream] || "") + String(chunk);
            const lines = text.split("\n");
            carry[stream] = lines.pop();
            for (const item of lines) line(item);
        },

        finish(outcome) {
            for (const stream of Object.keys(carry)) {
                if (carry[stream]) line(carry[stream]);
                delete carry[stream];
            }
            return verdictOf(seen, outcome || {});
        }
    };
}


function countsOf(seen) {

    const summary = seen.summary;

    if (summary.tests !== undefined || summary.pass !== undefined || summary.fail !== undefined) {
        return {
            tests: summary.tests ?? (summary.pass || 0) + (summary.fail || 0),
            passed: summary.pass || 0,
            failed: summary.fail || 0,
            cancelled: summary.cancelled || 0,
            skipped: summary.skipped || 0,
            todo: summary.todo || 0
        };
    }

    if (seen.jest) {
        return {
            tests: seen.jest.total || 0,
            passed: seen.jest.passed || 0,
            failed: seen.jest.failed || 0,
            cancelled: 0,
            skipped: seen.jest.skipped || 0,
            todo: seen.jest.todo || 0
        };
    }

    if (seen.mocha.passing !== undefined || seen.mocha.failing !== undefined) {
        const passed = seen.mocha.passing || 0;
        const failed = seen.mocha.failing || 0;
        return { tests: passed + failed, passed, failed, cancelled: 0, skipped: seen.mocha.pending || 0, todo: 0 };
    }

    if (seen.ratio) {
        return {
            tests: seen.ratio.total,
            passed: seen.ratio.passed,
            failed: seen.ratio.total - seen.ratio.passed,
            cancelled: 0,
            skipped: 0,
            todo: 0
        };
    }

    if (seen.tap && seen.top.ok + seen.top.notOk > 0) {
        const tests = seen.top.ok + seen.top.notOk;
        return { tests, passed: seen.top.ok, failed: seen.top.notOk, cancelled: 0, skipped: 0, todo: 0 };
    }

    return null;
}


function verdictOf(seen, { exitCode = null, signal = null, timedOut = false, command = "" }) {

    const counts = countsOf(seen);
    const testCommand = isTestCommand(command);

    if (!counts && !seen.tap && !testCommand) {
        return null;
    }

    const reasons = [];
    const executed = seen.top.ok + seen.top.notOk;
    const planned = seen.plan;
    const crashed = Boolean(signal) || timedOut ||
        (seen.tap && planned === null && executed > 0) ||
        (exitCode !== 0 && exitCode !== null && counts !== null && counts.failed === 0 && counts.cancelled === 0);

    if (timedOut) reasons.push("the test command timed out");
    else if (signal) reasons.push(`the test command was killed (${signal})`);

    if (exitCode !== 0 && exitCode !== null) reasons.push(`exit code ${exitCode}`);

    if (counts) {
        if (counts.failed > 0) reasons.push(`${counts.failed} failed`);
        if (counts.cancelled > 0) reasons.push(`${counts.cancelled} cancelled`);
        if (counts.tests === 0) reasons.push("no tests ran");
    }

    if (seen.tap && planned !== null && executed < planned) {
        reasons.push(`ran ${executed} of ${planned} planned`);
    }

    if (seen.tap && planned === null && executed > 0) {
        reasons.push("the TAP stream ended without its plan (the runner stopped early)");
    }

    if (crashed && counts && counts.failed === 0 && !timedOut && !signal && exitCode !== 0 && exitCode !== null) {
        reasons.push("the runner exited non-zero without a failing test: it crashed");
    }

    let verdict;

    if (reasons.length > 0) verdict = "fail";
    else if (counts) verdict = "pass";
    else verdict = "unknown";

    if (verdict === "unknown") reasons.push("no test summary in the output; do not report this run as passing");

    return {
        verdict,
        reasons,
        ...(counts || {}),
        planned: planned ?? undefined,
        executed: seen.tap ? executed : undefined,
        crashed: crashed || undefined,
        exit_code: exitCode
    };
}


module.exports = {
    createTally,
    isTestCommand
};
