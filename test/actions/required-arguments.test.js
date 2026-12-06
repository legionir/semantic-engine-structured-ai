"use strict";

/*
|--------------------------------------------------------------------------
| Required tool arguments (R1/R2)
|--------------------------------------------------------------------------
|
| A call that is missing a required argument fails BEFORE policy and
| approval, with a message that tells the model exactly how to resend it,
| so no human approval is ever burned on a call that cannot run.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");

process.env.WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || require("os").tmpdir();

const REPO = path.resolve(__dirname, "..", "..");

const context = require(path.join(REPO, "agent", "actions", "context"));
const {
    missingRequiredArguments,
    assertRequiredArguments
} = require(path.join(REPO, "agent", "actions", "ActionNormalizer"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const TOOLS = [
    {
        type: "function",
        function: {
            name: "fs_write",
            parameters: {
                type: "object",
                properties: { path: { type: "string" }, content: { type: "string" } },
                required: ["path", "content"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "git_log",
            parameters: {
                type: "object",
                properties: { cwd: { type: "string" } },
                required: ["cwd"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "no_required",
            parameters: { type: "object", properties: { a: { type: "string" } } }
        }
    }
];

context.bind({ toolsOf: () => TOOLS });


test("empty arguments report every missing required field", () => {

    assert.deepEqual(
        missingRequiredArguments("fs_write", {}),
        ["path", "content"]
    );
});


test("null and blank values count as missing", () => {

    assert.deepEqual(
        missingRequiredArguments("fs_write", { path: "a.txt", content: "   " }),
        ["content"]
    );

    assert.deepEqual(
        missingRequiredArguments("fs_write", { path: null, content: "x" }),
        ["path"]
    );
});


test("a call that fills every required argument reports nothing", () => {

    assert.deepEqual(
        missingRequiredArguments("fs_write", { path: "a.txt", content: "x" }),
        []
    );
});


test("a tool without required arguments always passes", () => {

    assert.deepEqual(missingRequiredArguments("no_required", {}), []);
    assert.deepEqual(missingRequiredArguments("unknown_tool", {}), []);
    assert.deepEqual(missingRequiredArguments("unknown_tool", null), []);
});


test("assertRequiredArguments throws with the repair guidance", () => {

    assert.throws(
        () => assertRequiredArguments("git_log", {}),
        /Missing required argument\(s\) for "git_log": cwd\. Resend this exact call/
    );
});


test("assertRequiredArguments is silent when the call can run", () => {

    assert.doesNotThrow(
        () => assertRequiredArguments("git_log", { cwd: "." })
    );
});


(async () => {

    let failed = 0;

    for (const { name, fn } of tests) {

        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }

    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);

})();
