"use strict";

/*
| Terminal output and exit code of a one-shot run.
|
| The answer goes to stdout, a wind-down action announces its reason on
| stderr too (RT-15), and a budget stop exits with the budget code so
| automation can tell a limit apart from a failure.
*/

const Headless = require("./HeadlessOutput");


function finish(action, EXIT, { json = false } = {}) {

    if (json) {

        process.stdout.write(
            `${JSON.stringify(action, null, 2)}\n`
        );

    } else if (action.response) {

        process.stdout.write(
            `\n${action.response.content}\n`
        );
    }

    /* RT-15: a wind-down final action is a budget stop, and its answer
       names the reason, so the reason is announced on stderr too. */
    if (!action.error && action.wind_down) {

        process.stderr.write(`\nagent: ${action.response.content}\n`);
    }

    process.exit(
        action.error || action.wind_down
            ? (Headless.budgetStop(action) ? EXIT.BUDGET : EXIT.FAILED)
            : EXIT.SUCCESS
    );
}


module.exports = {
    finish
};
