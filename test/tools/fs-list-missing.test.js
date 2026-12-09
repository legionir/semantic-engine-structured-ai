"use strict";

/*
|--------------------------------------------------------------------------
| Tools / fs_list on a missing path (RT-22, finding R44)
|--------------------------------------------------------------------------
|
| A not-yet-created folder is normal while the agent scaffolds a project,
| so listing it returns { exists: false, entries: [] } instead of throwing
| and failing the run. An existing folder keeps its entries.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORKSPACE =
    fs.mkdtempSync(path.join(os.tmpdir(), "rt22-fs-list-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.STRUCTURED_AI_DATA_HOME =
    fs.mkdtempSync(path.join(os.tmpdir(), "rt22-state-"));

const tools = require("../../agent/tools");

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


async function main() {

    await test("a path that was never created lists as exists:false, not a failure", async () => {

        const missing = `scaffold-target-${Date.now()}`;

        assert.ok(
            !fs.existsSync(path.join(WORKSPACE, missing)),
            "the fixture path must not exist before the call"
        );

        const result =
            await tools.executeTool("fs_list", { path: missing });

        assert.strictEqual(result.exists, false);
        assert.deepStrictEqual(result.entries, []);

    });

    await test("an existing folder still lists its entries", async () => {

        const dir = path.join(WORKSPACE, "present");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "note.txt"), "hi");

        const result =
            await tools.executeTool("fs_list", { path: "present" });

        assert.notStrictEqual(result.exists, false);
        assert.strictEqual(result.count, 1);
        assert.ok(
            result.entries.some(entry => entry.name === "note.txt"),
            "the created file must be listed"
        );

    });

    await test("an empty existing folder lists zero entries without failing", async () => {

        const dir = path.join(WORKSPACE, "empty");
        fs.mkdirSync(dir, { recursive: true });

        const result =
            await tools.executeTool("fs_list", { path: "empty" });

        assert.ok(Array.isArray(result.entries));
        assert.strictEqual(result.entries.length, 0);

    });

    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    try {
        tools.shutdown();
    } catch {
        /* ignore */
    }

    fs.rmSync(WORKSPACE, { recursive: true, force: true });

    process.exit(failed.length === 0 ? 0 : 1);

}


main().catch(error => {

    console.error(error);
    process.exit(1);

});
