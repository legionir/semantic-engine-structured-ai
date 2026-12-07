"use strict";

/*
|--------------------------------------------------------------------------
| Plan-only intent (R34)
|--------------------------------------------------------------------------
|
| A plain-language plan-only request ("only write the plan, don't write
| any code yet") must start the run in plan mode even when the composer
| toggle was not used, and an "execute the plan" style request must not.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");

process.env.WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || require("os").tmpdir();

const REPO = path.resolve(__dirname, "..", "..");
const { detectPlanOnly } = require(path.join(REPO, "agent", "runtime", "PlanOnlyIntent.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


test("English plan-only requests are detected", () => {

    assert.equal(detectPlanOnly("Only write a plan for the migration, do not write any code yet.").detected, true);
    assert.equal(detectPlanOnly("plan only, please").detected, true);
    assert.equal(detectPlanOnly("just the plan for now").detected, true);
    assert.equal(detectPlanOnly("no code yet, show me the approach").detected, true);
    assert.equal(detectPlanOnly("Write the plan and wait for my approval before anything is written").detected, true);
    assert.equal(detectPlanOnly("Draft a migration plan; do not write code until I approve it").detected, true);
    assert.equal(detectPlanOnly("Don't write any code yet, I want to discuss the approach").detected, true);
});


test("ordinary constraints on a coding task are not plan-only (review #5)", () => {

    assert.equal(detectPlanOnly("Fix the bug. Do not touch the config files.").detected, false);
    assert.equal(detectPlanOnly("Refactor the parser and wait for my review before pushing.").detected, false);
    assert.equal(detectPlanOnly("Add the endpoint, don't touch the generated code.").detected, false);
    assert.equal(detectPlanOnly("Explain the failure without writing any code.").detected, false);
    /* "plan" in another sentence does not lend the restriction its meaning */
    assert.equal(detectPlanOnly("Follow the plan in the docs. Do not touch the generated code.").detected, false);
});


test("Persian plan-only requests are detected", () => {

    assert.equal(detectPlanOnly("فقط پلن بنویس").detected, true);
    assert.equal(detectPlanOnly("بدون کد، فقط مرحله‌بندی").detected, true);
    assert.equal(detectPlanOnly("کد ننویس، فقط فهم مسئله").detected, true);
    assert.equal(detectPlanOnly("تا تأیید من چیزی ننویس").detected, true);
});


test("execution requests are never mistaken for plan-only", () => {

    assert.equal(detectPlanOnly("execute the plan now").detected, false);
    assert.equal(detectPlanOnly("implement the plan and show the diff").detected, false);
    assert.equal(detectPlanOnly("پلن رو اجرا کن").detected, false);
    assert.equal(detectPlanOnly("بدون پلن، مستقیم کد بزن").detected, false);
});


test("plain build requests are unaffected", () => {

    assert.equal(detectPlanOnly("Add a login form to the settings page").detected, false);
    assert.equal(detectPlanOnly("Fix the failing test in parser.test.js").detected, false);
    assert.equal(detectPlanOnly("Write the code for the exporter module").detected, false);
});


test("a successful plan-only run is finalized as planned, not completed", async () => {

    const { RunManager } = require("../../agent/runtime/RunManager");
    const manager = new RunManager();

    const planned = manager.createRun({
        task: "Create and save a plan without implementing it",
        planMode: true
    });

    const PlanOnlyOutcome = require("../../agent/runtime/PlanOnlyOutcome");
    const payload = PlanOnlyOutcome.runEndPayload({
        run: planned,
        planMode: true,
        finalAction: { action: "final", error: null },
        finalized: { report: null },
        mismatch: null,
        maxRunCostUsd: 0
    });

    assert.equal(payload.status, "planned");
    assert.equal(payload.plan_mode, true);
    assert.equal(planned.planned, true);

    await manager.execute(planned, async () => {});

    assert.equal(planned.status, "planned");

    const normal = manager.createRun({
        task: "Implement the approved plan",
        planMode: false
    });

    await manager.execute(normal, async () => {});

    assert.equal(normal.status, "completed");
});


test("empty and non-string input never detect", () => {

    assert.deepEqual(detectPlanOnly(""), { detected: false, marker: null });
    assert.deepEqual(detectPlanOnly("   "), { detected: false, marker: null });
    assert.deepEqual(detectPlanOnly(null), { detected: false, marker: null });
    assert.deepEqual(detectPlanOnly(undefined), { detected: false, marker: null });
    assert.deepEqual(detectPlanOnly(42), { detected: false, marker: null });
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
