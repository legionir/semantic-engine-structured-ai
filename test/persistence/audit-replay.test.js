"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const store = require("../../agent/persistence/EventStoreRepository");

test("console replay matches cold legacy scans and skips unrelated files once indexed", async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-replay-"));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "audit-replay-"));
    t.after(() => [root, other].forEach(dir => fs.rmSync(dir, { force: true, recursive: true })));
    const dir = store.storeRoot(root);
    fs.mkdirSync(dir);
    const append = (day, event, dest = dir) => fs.appendFileSync(path.join(dest, `${day}.jsonl`), `${JSON.stringify(event)}\n`);
    append("2026-01-01", { run_id: "chosen", seq: 1, text: "سلام" });
    append("2026-01-02", { run_id: "other", seq: 2 });
    append("2026-01-03", { run_id: "chosen", seq: 3 });
    fs.appendFileSync(path.join(dir, "2026-01-03.jsonl"), "not JSON\n");
    append("2026-01-04", { run_id: "other", seq: 4 });
    fs.mkdirSync(store.storeRoot(other));
    append("2026-01-01", { run_id: "chosen", seq: 999 }, store.storeRoot(other));

    const opens = [];
    const open = fs.promises.open;
    t.mock.method(fs.promises, "open", async (file, ...args) => { opens.push(file); return open(file, ...args); });
    const opts = { root, run_ids: ["chosen"] };
    assert.deepEqual(await store.queryReplay(opts), store.query(opts));
    assert.deepEqual(opens.map(file => path.basename(file)), [1, 2, 3, 4].map(day => `2026-01-0${day}.jsonl`));
    opens.length = 0;
    assert.deepEqual((await store.queryReplay(opts)).map(event => event.seq), [1, 3]);
    assert.deepEqual(opens.map(file => path.basename(file)), ["2026-01-01.jsonl", "2026-01-03.jsonl"]);

    append("2026-01-02", { run_id: "chosen", seq: 5 });
    assert.deepEqual((await store.queryReplay(opts)).map(event => event.seq), [1, 5, 3]);
    assert.deepEqual((await store.queryReplay({ ...opts, root: other })).map(event => event.seq), [999]);
    assert.deepEqual(await store.queryReplay({ ...opts, run_ids: [] }), []);
});
