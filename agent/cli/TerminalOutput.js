"use strict";

/*
| Terminal output and exit code of a one-shot run.
|
| The answer goes to stdout once. A wind-down action (RT-15) adds one line
| on stderr naming the budget that stopped it, never the answer a second
| time (review #19), and a budget stop exits with the budget code so
| automation can tell a limit apart from a failure.
|
| The process exits only after stdout has flushed: process.exit() right
| after a write can cut off a long answer on a pipe, so the exit runs in
| the write's callback with process.exitCode already set.
*/

const Headless = require("./HeadlessOutput");
const WindDown = require("../runtime/WindDown");


function defaultIo() {

    return {
        stdout: process.stdout,
        stderr: process.stderr,
        exit: code => process.exit(code)
    };
}


/* writes `text` to stdout (when any), then exits with `code` once it flushed */
function writeThenExit(text, code, io = defaultIo()) {

    process.exitCode = code;

    if (typeof text !== "string" || text === "") {
        io.exit(code);
        return;
    }

    io.stdout.write(text, () => io.exit(code));
}


/* the one stderr line of a wind-down action, or nothing */
function announceWindDown(action, io = defaultIo()) {

    if (action && !action.error && action.wind_down) {
        io.stderr.write(`\n${WindDown.stderrNotice(action)}\n`);
    }
}


function finish(action, EXIT, { json = false } = {}, io = defaultIo()) {

    const text = json
        ? `${JSON.stringify(action, null, 2)}\n`
        : action.response
            ? `\n${action.response.content}\n`
            : "";

    announceWindDown(action, io);

    writeThenExit(
        text,
        action.error || action.wind_down
            ? (Headless.budgetStop(action) ? EXIT.BUDGET : EXIT.FAILED)
            : EXIT.SUCCESS,
        io
    );
}


module.exports = {
    announceWindDown,
    finish,
    writeThenExit
};
