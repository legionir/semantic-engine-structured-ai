"use strict";

/*
| RT-17 (R4, R15, R35): the orchestrator coordinates; the implementation
| sub-agents write the project files. When Main writes project files
| directly while the plan still has open steps, the runtime says so once,
| as a runtime_notice naming the owning profiles.
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const engineContext = require(path.join(REPO, "agent", "runtime", "engineContext"));
const RunState = require(path.join(REPO, "agent", "runtime", "RunState"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

async function main() {

    engineContext.bind({
        settings: { get: () => undefined },
        mayDelegate: definition => definition === "delegating",
        currentPlanSummary: () => null
    });

    const planSummary = {
        exists: true,
        pending: 2,
        in_progress: 1,
        assigned_open_steps: [{ id: "step_2", agent: "implementation" }]
    };

    const write = path => ({ success: true, name: "fs_write", path });

    await test("a failed or non-write call never earns a notice", () => {
        const progress = {};
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [{ success: false, name: "fs_write", path: "src/failed.js" }], planSummary),
            null,
            "a failed write is not a write"
        );
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [{ success: true, name: "fs_read", path: "src/store.js" }], planSummary),
            null,
            "a read is not a write"
        );
        assert.equal(progress.mainWriteNotices, undefined, "nothing was recorded");
    });

    await test("the notice fires once, only for a delegating Main with an open plan", () => {
        const progress = {};

        const withoutPlan = { exists: false, pending: 0, in_progress: 0 };
        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [write("src/store.js")], withoutPlan),
            null,
            "no open plan, no notice"
        );

        const notice = RunState.noticeMainDirectWrite(progress, "delegating", [write("src/store.js")], planSummary);
        assert.ok(notice, "the first direct write with an open plan earns a notice");
        assert.equal(progress.mainWriteNotices, 1);

        assert.equal(
            RunState.noticeMainDirectWrite(progress, "delegating", [write("src/other.js")], planSummary),
            null,
            "the second write stays silent"
        );

        assert.equal(
            RunState.noticeMainDirectWrite({}, "solo", [write("src/solo.js")], planSummary),
            null,
            "a profile that may not delegate is never nudged"
        );
    });

    await test("the notice is a runtime_notice naming the owning profiles", () => {
        const notice = RunState.noticeMainDirectWrite({}, "delegating", [
            write("src/store.js"),
            { success: true, name: "fs_edit", path: "README.md" }
        ], planSummary);

        assert.equal(notice.role, "user");
        const parsed = JSON.parse(notice.content);
        assert.equal(parsed.type, "runtime_notice");
        assert.equal(parsed.notice, "main_direct_write");
        assert.deepEqual(parsed.written, ["src/store.js", "README.md"]);
        assert.ok(/implementation/.test(parsed.instruction), "the assigned profile is named");
        assert.equal(parsed.assigned_open_steps.length, 1, "the open assigned steps travel along");
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);

}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
