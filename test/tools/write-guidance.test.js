"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "rt03-write-guidance-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "rt03-write-guidance-data-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.PROCESS_SANDBOX_MODE = "test";

const RunState = require("../../agent/runtime/RunState");
const RegistryLoader = require("../../agent/registry/RegistryLoader");
const tools = require("../../agent/tools");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("repeated write failures include concrete chunking and recovery guidance", () => {
    const notice = JSON.parse(RunState.loopNoticeMessage("fs_write: Missing required argument(s): content", 2).content);

    assert.equal(notice.notice, "repeated_failure");
    assert.match(notice.detail, /one file per tool call/i);
    assert.match(notice.detail, /200 lines or 32 KiB/i);
    assert.match(notice.detail, /mode=overwrite/i);
    assert.match(notice.detail, /mode=append/i);
    assert.match(notice.detail, /never resend an earlier chunk/i);
    assert.match(notice.detail, /fs_edit or apply_patch/i);
});

test("non-write failures do not receive irrelevant file-writing guidance", () => {
    const notice = JSON.parse(RunState.loopNoticeMessage("fs_read: permission denied", 2).content);

    assert.doesNotMatch(notice.detail, /200 lines or 32 KiB/i);
    assert.match(notice.detail, /same call failed the same way/i);
});

test("path recovery guidance remains present alongside write guidance", () => {
    const notice = JSON.parse(RunState.loopNoticeMessage("fs_write: path does not exist", 2).content);

    assert.match(notice.detail, /200 lines or 32 KiB/i);
    assert.match(notice.detail, /discover the real layout/i);
});

test("the registered fs_write description explains safe chunked writes", () => {
    const schema = RegistryLoader.loadToolSchemas().find(item => item.function.name === "fs_write");

    assert.ok(schema);
    assert.match(schema.function.description, /one file per call/i);
    assert.match(schema.function.description, /200 lines or 32 KiB/i);
    assert.match(schema.function.description, /mode=overwrite/i);
    assert.match(schema.function.description, /mode=append/i);
});

test("a 500-line file can be written in two append-safe chunks", async () => {
    const firstChunk = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join("\n") + "\n";
    const secondChunk = Array.from({ length: 300 }, (_, index) => `line ${index + 201}`).join("\n") + "\n";

    await tools.executeTool("fs_write", {
        path: "chunked-output.txt",
        content: firstChunk,
        mode: "overwrite"
    }, { agent: "rt03-test" });

    await tools.executeTool("fs_write", {
        path: "chunked-output.txt",
        content: secondChunk,
        mode: "append"
    }, { agent: "rt03-test" });

    const actual = await fs.promises.readFile(path.join(WORKSPACE, "chunked-output.txt"), "utf8");
    const lines = actual.trimEnd().split("\n");

    assert.equal(lines.length, 500);
    assert.equal(lines[0], "line 1");
    assert.equal(lines[199], "line 200");
    assert.equal(lines[200], "line 201");
    assert.equal(lines[499], "line 500");
});

(async () => {
    let failed = 0;

    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed += 1;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }

    try {
        tools.shutdown();
    } catch {
        /* shutdown is best effort in this isolated test */
    }

    fs.rmSync(WORKSPACE, { recursive: true, force: true });
    fs.rmSync(DATA_HOME, { recursive: true, force: true });

    console.log(`\\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
