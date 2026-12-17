"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { fork, spawnSync } = require("child_process");
const { once } = require("events");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const backup = require("../../agent/os/Backup");
const catalog = require("../../agent/os/Catalog");
const notes = require("../../agent/os/Notes");
const manifest = require("../../docs/agent-os/example-manifest.json");
const worker = "worker-test";
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const cases = [];
const test = (name, run) => cases.push([name, run]);

async function scratch(fn) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os tasks café-"));
    try { await fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("due work, atomic claim, heartbeat and expired lease recovery", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10, readyAt: 20 });
    const first = queue.claim(root, { worker, at: 20, leaseMs: 5 });
    assert.equal(first.id, id);
    assert.equal(queue.claim(root, { worker, at: 21 }), null);
    assert.equal(queue.heartbeat(root, id, first.lease.token, 22), true);
    assert.equal(queue.claim(root, { worker, at: 25 }), null);
    assert.equal(queue.claim(root, { worker, at: 10022 }), null);
    assert.equal(queue.list(root)[0].result, "interrupted");
    const second = queue.claim(root, { worker: "worker-restart", at: 10522 });
    assert.equal(second.id, id);
    assert.equal(second.attempt, 2);
    assert.equal(queue.finish(root, id, first.lease.token, true, 10523), false);
    assert.equal(queue.finish(root, id, second.lease.token, true, 10523), true);
    assert.equal(queue.list(root)[0].status, "completed");
}));

test("pause and cancel fence outdated worker results, and terminal rows stay terminal", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10, readyAt: 20 });
    assert.equal(queue.claim(root, { worker, at: 19 }), null);
    const task = queue.claim(root, { worker, at: 20 });
    assert.equal(queue.control(root, id, "pause", 21), true);
    assert.equal(queue.finish(root, id, task.lease.token, true, 22), false);
    assert.equal(queue.claim(root, { worker, at: 23 }), null);
    assert.equal(queue.control(root, id, "resume", 24), true);
    const next = queue.claim(root, { worker, at: 24 });
    assert.equal(queue.control(root, id, "cancel", 25), true);
    assert.equal(queue.finish(root, id, next.lease.token, true, 26), false);
    assert.equal(queue.control(root, id, "resume", 27), false);
    assert.equal(queue.list(root)[0].status, "cancelled");
}));

test("competing processes cannot claim the same task and an aborted owner is fenced", () => scratch(async root => {
    const script = path.join(__dirname, "fixtures", "claim.js");
    const id = queue.enqueue(root, manifest, { at: 10 });
    const entries = ["worker-first", "worker-second"].map(label => {
        const child = fork(script, [root, label], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
        return { child, done: once(child, "close"), answer: once(child, "message", { signal: AbortSignal.timeout(8000) }) };
    });
    try {
        for (const { child } of entries) child.send({ at: 20 });
        const replies = await Promise.all(entries.map(entry => entry.answer));
        assert.equal(replies.filter(([result]) => result.claimed === id).length, 1);
        assert.equal(queue.list(root)[0].status, "running");
    } finally {
        for (const { child } of entries) child.kill("SIGKILL");
        await Promise.all(entries.map(entry => entry.done));
    }
    assert.equal(queue.claim(root, { worker, at: 119 }), null);
    assert.equal(queue.claim(root, { worker, at: 120 }), null);
    assert.equal(queue.list(root)[0].result, "interrupted");
    const recovered = queue.claim(root, { worker, at: 620 });
    assert.equal(recovered.id, id);
    assert.equal(recovered.attempt, 2);
}));

test("worker errors back off and stop permanently at the attempt limit", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10 });
    for (const at of [10, 510, 1510, 3510]) {
        const task = queue.claim(root, { worker, at });
        assert.equal(task.id, id);
        assert.equal(queue.finish(root, id, task.lease.token, false, at), true);
        assert.equal(queue.claim(root, { worker, at }), null);
    }
    const [entry] = queue.list(root);
    assert.equal(entry.attempt, 4);
    assert.equal(entry.status, "failed");
    assert.equal(entry.result, "max-attempts");
}));

test("a child crash during validation does not crash the driver or mark the job completed", () => scratch(async root => {
    const id = queue.enqueue(root, manifest);
    const script = path.join(root, "fixture-crash.js");
    fs.writeFileSync(script, 'process.once("message", () => process.exit(3));\n');
    const result = await workOnce(root, { start: (_script, args, options) => fork(script, args, options) });
    assert.deepEqual(result, { taskId: id, accepted: false });
    assert.equal(queue.list(root)[0].result, "worker-failed");
}));

test("independent CLI and worker processes publish the validated result after reopening", () => scratch(root => {
    const manifestPath = path.resolve(__dirname, "../../docs/agent-os/example-manifest.json");
    const run = args => {
        const child = spawnSync(process.execPath, [cli, root, ...args], { encoding: "utf8", timeout: 8000 });
        assert.equal(child.status, 0, child.stderr || String(child.error));
        return JSON.parse(child.stdout);
    };
    const before = run(["doctor"]);
    assert.equal(before.queue.entries, 0);
    assert.equal(before.worker, "one-shot-manifest-validation");
    const { taskId } = run(["queue-validation", manifestPath]);
    assert.deepEqual(run(["work-once"]), { taskId, accepted: true });
    assert.equal(run(["work-once"]), null);
    const [entry] = run(["tasks"]);
    assert.equal(entry.status, "completed");
    assert.equal(entry.result, "manifest-valid");
    assert.equal(entry.attempt, 1);
    assert.equal(Object.hasOwn(entry, "lease"), false);
    assert.equal(run(["doctor"]).queue.entries, 1);
}));

test("backup and restore preserve the catalog and tasks without replacing existing data", () => scratch(root => {
    const db = path.join(root, "offline-state");
    const file = path.join(root, "seed.agent-os-backup.json");
    catalog.register(db, manifest, { actor: "tester", correlationId: "snapshot", at: 10 });
    const id = queue.enqueue(db, manifest, { at: 15 });
    notes.save(db, { revision: 0, text: "Backup test note" });
    const { checksum } = backup.exportBackup(db, file);
    assert.throws(() => backup.exportBackup(db, file), { code: "EEXIST" });
    queue.control(db, id, "cancel", 20);
    const restored = backup.restoreBackup(root, file);
    assert.equal(restored.checksum, checksum);
    assert.notEqual(restored.root, db);
    assert.deepEqual(catalog.list(restored.root), [manifest]);
    assert.deepEqual(notes.read(restored.root), notes.read(db));
    assert.equal(queue.list(restored.root)[0].status, "queued");
    assert.equal(queue.list(db)[0].status, "cancelled");
    const contents = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, contents.replace("Reading List", "Changed List"));
    const before = fs.readdirSync(root).length;
    assert.throws(() => backup.restoreBackup(root, file), { code: "OS_BACKUP_INVALID" });
    assert.equal(fs.readdirSync(root).length, before);
}));

test("backup refuses active validation leases", () => scratch(root => {
    queue.enqueue(root, manifest, { at: 10 });
    queue.claim(root, { worker, at: 10 });
    const target = path.join(root, "active.agent-os-backup.json");
    assert.throws(() => backup.exportBackup(root, target), { code: "OS_BACKUP_ACTIVE_TASKS" });
    assert.equal(fs.existsSync(target), false);
}));

async function main() {
    let passed = 0;
    for (const [name, run] of cases) {
        try {
            await run();
            passed++;
            console.log(`OK ${name}`);
        } catch (error) {
            console.error(`FAIL ${name}: ${error.stack}`);
            process.exitCode = 1;
        }
    }
    console.log(`${passed}/${cases.length} passed`);
}
main();
