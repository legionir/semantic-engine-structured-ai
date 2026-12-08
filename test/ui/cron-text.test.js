"use strict";

/*
| W4-7 / B1 (item 48): the Schedules panel reads a cron as a sentence and
| says what is wrong with one as it is typed. The browser check must agree
| with the server's parser (agent/schedule/CronExpression.js): anything the
| form accepts the server accepts, and the reverse.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const CronExpression = require("../../agent/schedule/CronExpression");

const results = [];


async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


function serverTakes(expression) {
    try {
        CronExpression.parse(expression);
        return true;
    } catch {
        return false;
    }
}


async function main() {

    const { cronProblem, cronText } = await import(pathToFileURL(
        path.join(__dirname, "..", "..", "web", "public", "app", "cron-text.js")
    ).href);

    await test("common crons read as sentences", () => {
        const cases = [
            ["* * * * *", "Every minute"],
            ["*/15 * * * *", "Every 15 minutes"],
            ["0 * * * *", "Every hour"],
            ["@hourly", "Every hour"],
            ["5 * * * *", "Every hour at :05"],
            ["0 */6 * * *", "Every 6 hours at :00"],
            ["30 2 * * *", "Every day at 02:30"],
            ["@daily", "Every day at 00:00"],
            ["0 9 * * mon-fri", "Weekdays at 09:00"],
            ["0 9 * * 1-5", "Weekdays at 09:00"],
            ["0 10 * * 0,6", "Weekends at 10:00"],
            ["0 8 * * 1,3", "Every Monday, Wednesday at 08:00"],
            ["0 8 * * 7", "Every Sunday at 08:00"],
            ["0 0 1 * *", "Monthly on day 1 at 00:00"],
            ["0 12 25 dec *", "Every year on 25 December at 12:00"],
            ["@yearly", "Every year on 1 January at 00:00"]
        ];
        for (const [cron, words] of cases) assert.equal(cronText(cron), words, cron);
    });

    await test("a valid cron with no plain reading gives null, not a wrong sentence", () => {
        for (const cron of ["0-30/10 9 * * *", "0 9,17 * * *", "0 9 1-7 * mon", "0 9 */2 * *"]) {
            assert.equal(cronProblem(cron), null, cron);
            assert.equal(cronText(cron), null, cron);
        }
    });

    await test("an invalid cron gets a problem in words and no sentence", () => {
        assert.match(cronProblem(""), /Enter a cron/);
        assert.match(cronProblem("0 9 * *"), /5 fields/);
        assert.match(cronProblem("0 9 * * * *"), /5 fields/);
        assert.match(cronProblem("61 * * * *"), /minute 61 is outside 0-59/);
        assert.match(cronProblem("0 24 * * *"), /hour 24 is outside 0-23/);
        assert.match(cronProblem("0 9 0 * *"), /day 0 is outside 1-31/);
        assert.match(cronProblem("0 9 * 13 *"), /month 13/);
        assert.match(cronProblem("0 9 * * funday"), /"funday" is not a weekday/);
        assert.match(cronProblem("0 9 * * 5-1"), /runs backwards/);
        assert.match(cronProblem("*/0 * * * *"), /step "0"/);
        assert.match(cronProblem("0 9 ,1 * *"), /in the day field/);
        for (const cron of ["", "0 9 * *", "61 * * * *", "0 9 * * 5-1"]) assert.equal(cronText(cron), null, cron);
    });

    await test("the form and the server agree on what is a cron", () => {
        const samples = [
            "* * * * *", "*/5 * * * *", "0 9 * * mon-fri", "0 9 * * MON", "15 3 1,15 * *", "0 0 1 jan *",
            "@hourly", "@weekly", "@monthly", "0 9 * * 7", "0-59/30 * * * *",
            "", "0 9 * *", "60 * * * *", "0 9 * * 8", "0 9 32 * *", "0 9 * 0 *", "a b c d e",
            "*/0 * * * *", "1/2/3 * * * *", "0 9 * * 5-1", "@sometimes"
        ];
        for (const cron of samples) {
            assert.equal(cronProblem(cron) === null, serverTakes(cron), `"${cron}": form ${cronProblem(cron) === null ? "takes" : "refuses"} it, server does not agree`);
        }
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
