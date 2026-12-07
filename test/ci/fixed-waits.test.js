"use strict";

/*
|--------------------------------------------------------------------------
| No fixed waits for state in the web and UI tests (plan T5)
|--------------------------------------------------------------------------
|
| `await new Promise(r => setTimeout(r, 1000))` before an assertion waits
| for a time instead of the state: too short on a slow runner, too long
| everywhere else. Waits up to 200 ms (one tick of a debounce) are fine;
| anything longer must wait for the state (test/helpers/wait-for.js) or
| be a deadline inside Promise.race. The few that measure time on purpose
| are listed here with the reason.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const ROOTS = ["test/web", "test/ui"];
const LIMIT_MS = 200;

/* "file:line" -> why a fixed time is the point of the test */
const ALLOWED = new Map([
    ["test/web/operator-units.test.js:465", "a real shell gets 300 ms to start before input; a pipe-mode shell prints no prompt to wait for"]
]);

const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}

function files() {
    const found = [];
    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith(".js")) found.push(full);
        }
    };
    for (const root of ROOTS) walk(path.join(REPO, root));
    return found;
}

/* bare sleeps: new Promise(r => setTimeout(r, N)) not used as a race deadline */
function fixedWaits(source) {
    const found = [];
    const lines = source.split("\n");
    lines.forEach((line, index) => {
        const sleeps = [
            ...line.matchAll(/new Promise\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*setTimeout\(\s*\1\s*,\s*([\d_]+)\s*\)\s*\)/g),
            /* the local helpers: sleep(500), wait(500), delay(500) */
            ...line.matchAll(/\b(sleep|wait|delay|pause)\(\s*([\d_]+)\s*\)/g)
        ];
        for (const match of sleeps) {
            const ms = Number(match[2].replace(/_/g, ""));
            if (ms > LIMIT_MS && !/Promise\.race/.test(line)) found.push({ line: index + 1, ms });
        }
    });
    return found;
}

test("no web or UI test sleeps longer than 200 ms waiting for a state", () => {
    const offenders = [];
    const used = new Set();
    for (const file of files()) {
        const relative = path.relative(REPO, file).split(path.sep).join("/");
        for (const wait of fixedWaits(fs.readFileSync(file, "utf8"))) {
            const key = `${relative}:${wait.line}`;
            if (!ALLOWED.has(key)) offenders.push(`${key} (${wait.ms} ms)`);
            else used.add(key);
        }
    }
    assert.deepEqual([...ALLOWED.keys()].filter(key => !used.has(key)), [], "an allowlist entry no longer matches: remove it");
    assert.deepEqual(offenders, [], "wait for the state with test/helpers/wait-for.js instead");
});

test("the detector sees a bare sleep and ignores deadlines and short ticks", () => {
    const sample = [
        "await new Promise(resolve => setTimeout(resolve, 1000));",
        "await Promise.race([done, new Promise(done => setTimeout(done, 5000))]);",
        "await new Promise(r => setTimeout(r, 25));",
        "await new Promise((resolve) => setTimeout(resolve, 1_500));",
        "await sleep(300);",
        "await sleep(150);"
    ].join("\n");
    assert.deepEqual(fixedWaits(sample), [{ line: 1, ms: 1000 }, { line: 4, ms: 1500 }, { line: 5, ms: 300 }]);
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
