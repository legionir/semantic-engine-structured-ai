"use strict";

/*
|--------------------------------------------------------------------------
| Event store and journal write path (plan D6)
|--------------------------------------------------------------------------
|
| A folder that cannot be written yields a visible error in the
| application log (event store and journal alike), and a day file of
| 100 MB is queried with bounded memory.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "append-path-"));
process.env.WORKSPACE_ROOT = ROOT;
process.env.STRUCTURED_AI_DATA_HOME = path.join(ROOT, "home");
process.env.EVENTSTORE_ENABLED = "true";
process.env.JOURNAL_ENABLED = "true";
process.env.AGENT_VERBOSE = "0";

const REPO = path.resolve(__dirname, "..", "..");
const eventstore = require(path.join(REPO, "agent", "persistence", "EventStoreRepository.js"));
const journal = require(path.join(REPO, "agent", "persistence", "JournalRepository.js"));
const { logs } = require(path.join(REPO, "agent", "runtime", "LogStore.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


/* A data root nothing can be written under, for any user on any OS
   (root ignores modes, Windows has none): a plain file where each
   folder should be */
function unwritableRoot() {

    const root = fs.mkdtempSync(path.join(ROOT, "readonly-"));
    fs.writeFileSync(path.join(root, "eventstore"), "");
    fs.writeFileSync(path.join(root, "journal"), "");
    return root;
}


test("an event store and a journal that cannot be written are errors in the application log", async () => {

    /* the default data root, with plain files where both folders belong:
       nothing can be created below them, whoever runs the test */
    const DataRoot = require(path.join(REPO, "agent", "persistence", "DataRoot.js"));
    const root = DataRoot.defaultDataRoot();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "eventstore"), "");
    fs.writeFileSync(path.join(root, "journal"), "");

    try {
        assert.equal(await eventstore.appendQueued({ type: "run:start", at: Date.now(), seq: 1, run_id: "r1" }), false);
        await eventstore.flush();
        const stored = logs.list({ source: "eventstore" }).filter(entry => entry.level === "error");
        assert.equal(stored.length, 1);
        assert.match(stored[0].message, /could not write .*eventstore/);

        journal.onEvent({ type: "run:start", at: Date.now(), seq: 2, run_id: "journal-run", task: "t" });
        await journal.flush();
        const journaled = logs.list({ source: "journal" }).filter(entry => entry.level === "error");
        assert.equal(journaled.length, 1);
        assert.match(journaled[0].message, /could not write .*journal/);
        assert.ok(journal._state.last_error, "last_error still says what failed");
    } finally {
        fs.rmSync(path.join(root, "eventstore"), { force: true });
        fs.rmSync(path.join(root, "journal"), { force: true });
    }
});


test("a failing file is logged once per error, so a full disk does not flood the log", async () => {

    const root = unwritableRoot();
    const AppendQueue = require(path.join(REPO, "agent", "persistence", "AppendQueue.js"));
    const file = path.join(root, "journal", "2026-11-25", "main_agent.jsonl");
    const before = logs.list({ source: "journal" }).length;

    for (let index = 0; index < 5; index++) {
        assert.equal(await AppendQueue.append(file, "{}\n", { source: "journal" }), false);
    }
    const added = logs.list({ source: "journal" }).slice(before);
    assert.equal(added.length, 1, "a full disk does not flood the log");
    assert.equal(added[0].level, "error");
});


test("query() on a 100 MB day holds only what matches", async () => {

    const root = fs.mkdtempSync(path.join(ROOT, "big-"));
    const dir = path.join(root, "eventstore");
    fs.mkdirSync(dir, { recursive: true });
    const day = "2026-11-25";
    const file = path.join(dir, `${day}.jsonl`);
    const filler = `${JSON.stringify({ type: "tool:output", run_id: "other", seq: 0, text: "é".repeat(200) })}\n`;
    const block = filler.repeat(Math.ceil(1024 * 1024 / filler.length));
    const descriptor = fs.openSync(file, "w");
    for (let index = 0; index < 100; index++) {
        fs.writeSync(descriptor, block);
        fs.writeSync(descriptor, `${JSON.stringify({ type: "run:start", run_id: "wanted", seq: index })}\n`);
    }
    fs.closeSync(descriptor);
    assert.ok(fs.statSync(file).size >= 100 * 1024 * 1024);

    const found = eventstore.query({ run_id: "wanted", date: `${day}T12:00:00Z`, root });
    assert.deepEqual(found.map(event => event.seq), Array.from({ length: 100 }, (_, index) => index));

    /* A fresh process runs only query; maxRSS is an OS high-water mark
       that includes the Buffer allocations a heap sample cannot see. */
    const script = `
        const store = require(process.argv[1]);
        const base = process.resourceUsage().maxRSS;
        const found = store.query({ run_id: "wanted", date: process.argv[2], root: process.argv[3] });
        if (found.length !== 100) process.exit(2);
        console.log(process.resourceUsage().maxRSS - base);
    `;
    const child = spawnSync(process.execPath, ["-e", script,
        path.join(REPO, "agent", "persistence", "EventStoreRepository.js"), day, root], { encoding: "utf8", timeout: 30000 });
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    const peakKb = Number(child.stdout.trim());
    assert.ok(child.stdout.trim() && Number.isFinite(peakKb) && peakKb < 80 * 1024, `query peak grew by ${peakKb} KiB`);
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
    for (const entry of fs.readdirSync(ROOT)) {
        try { fs.chmodSync(path.join(ROOT, entry), 0o700); } catch { /* not ours */ }
    }
    fs.rmSync(ROOT, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
