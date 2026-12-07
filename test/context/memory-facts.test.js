"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const ROOT = path.resolve(__dirname, "..", "..");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "rt15-memory-facts-"));

process.env.STRUCTURED_AI_DATA_HOME = HOME;
process.env.WORKSPACE_ROOT = HOME;

const MemoryFacts = require(path.join(ROOT, "agent", "context", "MemoryFacts"));
const MemoryCoordinator = require(path.join(ROOT, "agent", "context", "MemoryCoordinator"));
const MemoryRepository = require(path.join(ROOT, "agent", "persistence", "MemoryRepository"));
const ArchiveTools = require(path.join(ROOT, "agent", "tools", "memory", "ArchiveTools"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("file mutations and patch headers are retained as structured memory facts", () => {
    const messages = [
        {
            role: "assistant",
            tool_calls: [
                { function: { name: "fs_write", arguments: JSON.stringify({ path: "src/runtime.js", content: "..." }) } },
                { function: { name: "apply_patch", arguments: JSON.stringify({ patch: "*** Begin Patch\n*** Update File: src/agent.js\n*** Add File: test/agent.test.js\n*** End Patch"  }) } },
                { function: { name: "fs_delete", arguments: JSON.stringify({ path: "old/unused.js" }) } },
                { function: { name: "plan_update", arguments: JSON.stringify({ updates: [{ id: "S4", status: "done", evidence: "Added runtime validation" }] }) } }
            ]
        },
        { role: "tool", content: "write complete" }
    ];

    const exchanges = [{ start: 0, end: 1 }];
    const facts = MemoryFacts.extractFacts(messages, exchanges);

    assert.deepStrictEqual(facts.files.sort(), [
        "old/unused.js",
        "src/agent.js",
        "src/runtime.js",
        "test/agent.test.js"
    ]);
    assert.ok(facts.decisions.some(value => /S4/.test(value)));
    assert.ok(facts.decisions.some(value => /Added runtime validation/.test(value)));
    assert.ok(facts.decisions.some(value => /step=S4/.test(value) && /status=done/.test(value)));

    const material = MemoryFacts.buildMaterial(messages, exchanges);
    assert.ok(material.includes("src/runtime.js"));
    assert.ok(material.includes("src/agent.js"));
    assert.ok(material.includes("plan_update"));
});


test("condensation preserves previously stored paths and decisions", async () => {
    const memory = MemoryRepository.emptyMemory();
    memory.files = ["src/legacy.js", "test/legacy.test.js"];
    memory.decisions = ["Keep the compatibility adapter stable"];
    memory.open_tasks = ["x".repeat(50000)];

    const summary = Object.fromEntries(
        MemoryCoordinator.FIELDS.map(field => [field, []])
    );
    const result = await MemoryCoordinator.condense(
        memory,
        async () => JSON.stringify(summary)
    );

    assert.equal(result.condensed, true);
    assert.ok(result.memory.files.includes("src/legacy.js"));
    assert.ok(result.memory.files.includes("test/legacy.test.js"));
    assert.ok(result.memory.decisions.includes("Keep the compatibility adapter stable"));
});

test("the dedicated files memory field survives persistence round trips", () => {
    const memory = MemoryRepository.emptyMemory();
    memory.files = ["src/runtime.js", "test/runtime.test.js"];
    memory.decisions = ["Use the shared runtime validator"];

    MemoryRepository.saveMemory(memory);
    const loaded = MemoryRepository.loadMemory();

    assert.deepStrictEqual(loaded.files, memory.files);
    assert.deepStrictEqual(loaded.decisions, memory.decisions);
});

test("archive search warns on the fifth call and stops querying after the limit", () => {
    const context = { runId: "rt15-archive-limit-test", agent: "test" };
    let finalAllowed;

    for (let index = 1; index <= ArchiveTools.ARCHIVE_SEARCH_LIMIT; index++) {
        const result = ArchiveTools.archive_search({ query: "src/runtime.js" }, context);
        assert.equal(result.search_count, index);
        assert.equal(result.limit_reached, false);
        finalAllowed = result;
    }

    assert.match(finalAllowed.note, /final allowed archive_search/i);

    const blocked = ArchiveTools.archive_search({ query: "src/runtime.js" }, context);
    assert.equal(blocked.search_count, ArchiveTools.ARCHIVE_SEARCH_LIMIT + 1);
    assert.equal(blocked.limit_reached, true);
    assert.equal(blocked.searched, 0);
    assert.equal(blocked.returned, 0);
    assert.match(blocked.note, /do not search again/i);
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

    fs.rmSync(HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
