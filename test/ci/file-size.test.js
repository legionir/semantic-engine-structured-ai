"use strict";

/*
|--------------------------------------------------------------------------
| The 500-line rule with a shrinking baseline (plan T6)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const size = require(path.join(REPO, "ci", "check-file-size.js"));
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

test("no new file over 500 lines and no baseline file grew", () => {
    assert.deepEqual(size.check().problems, []);
});

test("the baseline lists only files still over the limit, at their current length or less", () => {
    const current = size.sources();
    for (const [file, lines] of Object.entries(size.baseline())) {
        assert.ok(current[file] > size.limit(), `${file} is no longer over the limit: run ci/check-file-size.js --update`);
        assert.ok(current[file] <= lines, `${file} grew past its baseline`);
    }
    assert.ok(Object.keys(size.baseline()).length < 33, "the audit's 33 files: the baseline shrinks phase by phase");
});

test("growth, a new long file and a shrink are each told apart", () => {
    const recorded = { "a.js": 600, "b.js": 700 };
    const { problems, shrunk } = size.check({ "a.js": 610, "b.js": 650, "c.js": 501, "d.js": 500 }, recorded);
    assert.deepEqual(problems, ["a.js: grew from 600 to 610 lines; it may only shrink", "c.js: 501 lines (limit 500); split it"]);
    assert.deepEqual(shrunk, ["b.js: 700 -> 650"]);
    assert.deepEqual(size.updated({ "a.js": 590, "b.js": 480 }, recorded), { "a.js": 590 });
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
