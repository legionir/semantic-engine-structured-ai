"use strict";

/*
|--------------------------------------------------------------------------
| Widget seeding on first use (B11)
|--------------------------------------------------------------------------
|
| The dashboard folder is created inside a data root that already exists,
| so seeding must check the folder itself, not its parent. A fresh data
| home must end up with the sample widgets on the first list call.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "widget-seed-"));
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.WORKSPACE_ROOT = DATA_HOME;

const REPO = path.resolve(__dirname, "..", "..");
const WidgetStore = require(path.join(REPO, "agent", "dashboard", "WidgetStore.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


test("the first list call seeds the sample widgets", async () => {

    const dir = WidgetStore.dashboardDir(DATA_HOME);

    assert.equal(fs.existsSync(dir), false, "dashboard folder does not exist yet");
    assert.equal(fs.existsSync(DATA_HOME), true, "the data root itself does");

    const { widgets } = await WidgetStore.list({ dataHome: DATA_HOME });

    const names = fs.readdirSync(dir).filter(name => name.endsWith(".json"));

    assert.ok(names.length > 0, `expected sample widgets, got ${JSON.stringify(names)}`);
    assert.deepEqual(widgets.map(widget => widget.id).sort(), names.map(name => name.slice(0, -5)).sort());
});


test("a second list call does not duplicate or reseed", async () => {

    const dir = WidgetStore.dashboardDir(DATA_HOME);

    fs.writeFileSync(path.join(dir, "mine.json"), JSON.stringify({
        id: "mine", title: "Mine", section: "Test", display: "block", text: "hello"
    }));

    await WidgetStore.list({ dataHome: DATA_HOME });

    assert.equal(fs.existsSync(path.join(dir, "mine.json")), true, "user widget survives");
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

    fs.rmSync(DATA_HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);

})();
