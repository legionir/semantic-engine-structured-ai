"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { fork, spawn, spawnSync } = require("child_process");
const { once } = require("events");
const { waitFor } = require("../helpers/wait-for");
const queue = require("../../agent/os/TaskStore");
const { activeAttempt, digestManifest } = require("../../agent/os/TaskHistory");
const { workOnce } = require("../../agent/os/TaskRunner");
const backup = require("../../agent/os/Backup");
const catalog = require("../../agent/os/Catalog");
const notes = require("../../agent/os/Notes");
const { restoreMarker } = require("../../agent/os/StoreGuard");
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
    assert.throws(() => queue.finish(root, id, second.lease.token, true, 10523), { code: "OS_TASK_EVIDENCE_MISSING" });
    assert.equal(queue.checkpoint(root, id, second.lease.token, { attemptId: activeAttempt(second).id, digest: digestManifest(manifest) }, 10523), true);
    assert.equal(queue.finish(root, id, second.lease.token, true, 10524), true);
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

test("a standalone validation daemon notices an earlier wake and processes only that eligible job", () => scratch(async root => {
    const workerProcess = spawn(process.execPath, [cli, root, "worker"], { stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(workerProcess, "close");
    let report = "";
    workerProcess.stdout.on("data", packet => { report = (report + packet).slice(-2048); });
    workerProcess.stderr.on("data", packet => { report = (report + packet).slice(-2048); });
    try {
        await waitFor(() => report.includes('"status":"ready"'), { label: "standalone Worker startup", timeoutMs: 8000 });
        const dormant = queue.enqueue(root, manifest, { readyAt: Date.now() + 60_000 });
        const selected = queue.enqueue(root, manifest, { readyAt: Date.now() + 48_000 });
        assert.equal(queue.requestWake(root, selected, "explicit-event"), true);
        await waitFor(() => report.includes(selected), { label: "local Worker validation result", timeoutMs: 10_000 });
        const [waiting, completed] = queue.list(root);
        assert.equal(completed.id, selected);
        assert.equal(completed.status, "completed");
        assert.equal(completed.attempts.length, 1);
        assert.equal(waiting.id, dormant);
        assert.equal(waiting.status, "queued");
    } finally {
        workerProcess.kill("SIGTERM");
        const timer = setTimeout(() => workerProcess.kill("SIGKILL"), 5000);
        try {
            const [code] = await closed;
            if (process.platform !== "win32") {
                assert.equal(code, 0, report);
                assert.match(report, /"status": "stopped"/);
            }
        } finally { clearTimeout(timer); }
    }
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
    const future = String(Date.now() + 60_000);
    const inputs = ["queue-validation", manifestPath, "--ready-at-ms", future, "--priority", "0", "--request-id", "job-fixture", "--hold-for-review", "true"];
    const { taskId } = run(inputs);
    assert.equal(run(inputs).taskId, taskId);
    assert.equal(run(["work-once"]), null);
    assert.equal(run(["wake", taskId, "fixture-event"]).changed, false);
    assert.equal(run(["approve-review", taskId]).changed, true);
    assert.equal(run(["wake", taskId, "fixture-event"]).changed, true);
    assert.deepEqual(run(["work-once"]), { taskId, accepted: true });
    assert.equal(run(["work-once"]), null);
    const [entry] = run(["tasks"]);
    assert.equal(entry.status, "completed");
    assert.equal(entry.result, "manifest-valid");
    assert.equal(entry.attempt, 1);
    assert.equal(entry.attempts[0].outcome, "completed");
    assert.equal(entry.attempts[0].checkpoint.digest, digestManifest(manifest));
    const { validationMicros, cpuMicros, rssBytes } = entry.attempts[0].checkpoint.metrics;
    assert.ok(Number.isSafeInteger(validationMicros) && validationMicros >= 0);
    assert.ok(Number.isSafeInteger(cpuMicros) && cpuMicros >= 0);
    assert.ok(Number.isSafeInteger(rssBytes) && rssBytes > 0);
    assert.equal(Object.hasOwn(entry, "lease"), false);
    assert.equal(run(["doctor"]).queue.entries, 1);
}));

test("a controller interruption after a checkpoint recovers without another validation", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10 });
    const first = queue.claim(root, { worker, at: 10, leaseMs: 100 });
    const proof = { attemptId: activeAttempt(first).id, digest: digestManifest(manifest) };
    assert.throws(() => queue.checkpoint(root, id, first.lease.token, { ...proof, digest: "0".repeat(64) }, 20), { code: "OS_TASK_EVIDENCE_INVALID" });
    assert.throws(() => queue.checkpoint(root, id, first.lease.token, { ...proof, metrics: { validationMicros: 1, cpuMicros: 1, rssBytes: -1 } }, 20), { code: "OS_TASK_EVIDENCE_INVALID" });
    assert.equal(queue.checkpoint(root, id, first.lease.token, proof, 20), true);
    assert.throws(() => queue.finish(root, id, first.lease.token, false, 21), { code: "OS_TASK_EVIDENCE_CONFLICT" });
    assert.equal(queue.list(root)[0].status, "running");
    assert.equal(queue.claim(root, { worker, at: 109 }), null);
    assert.equal(queue.claim(root, { worker, at: 110 }), null);
    const [row] = queue.list(root);
    assert.equal(row.status, "completed");
    assert.equal(row.attempt, 1);
    assert.equal(row.attempts[0].outcome, "recovered");
    assert.equal(queue.finish(root, id, first.lease.token, true, 111), false);
}));

test("a killed controller leaves a verified checkpoint available to a fresh process", () => scratch(async root => {
    const script = path.join(__dirname, "fixtures", "claim.js");
    const id = queue.enqueue(root, manifest, { at: 10 });
    const child = fork(script, [root, "worker-proof"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const closed = once(child, "close");
    const command = async data => {
        const reply = once(child, "message", { signal: AbortSignal.timeout(8000) });
        child.send(data);
        return (await reply)[0];
    };
    try {
        assert.equal((await command({ at: 10 })).claimed, id);
        assert.equal((await command({ at: 20, validate: true })).recorded, true);
    } finally {
        child.kill("SIGKILL");
        await closed;
    }
    assert.equal(queue.claim(root, { worker, at: 110 }), null);
    const [entry] = queue.list(root);
    assert.equal(entry.id, id);
    assert.equal(entry.attempt, 1);
    assert.equal(entry.attempts[0].outcome, "recovered");
}));

for (const at of ["before", "after"]) {
    test(`an interrupted queue commit ${at} rename keeps a complete snapshot and fails closed`, () => scratch(async root => {
        const script = path.join(__dirname, "fixtures", "crash-during-write.js");
        const target = path.join(root, "tasks.json");
        const lock = path.join(root, "run.lock");
        const kept = queue.enqueue(root, manifest, { at: 10 });
        const original = fs.readFileSync(target, "utf8");
        const child = spawn(process.execPath, [script, root, at], { stdio: ["ignore", "pipe", "pipe"] });
        const closed = once(child, "close");
        try {
            const [chunk] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
            assert.match(String(chunk), /transaction checkpoint/);
            assert.equal(JSON.parse(fs.readFileSync(lock, "utf8")).pid, child.pid);
            assert.throws(() => queue.claim(root, { at: 21, worker }), { code: "RUN_LOCKED" });
            if (at === "before") assert.equal(fs.readFileSync(target, "utf8"), original);
        } finally {
            child.kill("SIGKILL");
            await closed;
        }
        const committed = queue.list(root);
        assert.equal(committed[0].id, kept);
        assert.equal(committed.length, at === "after" ? 2 : 1);
        assert.throws(() => queue.claim(root, { at: 22, worker }), { code: "RUN_LOCKED" });
        // Only this stopped, isolated child used the private fixture. Do not
        // remove a lock in an actual store until all its processes are stopped.
        assert.equal(JSON.parse(fs.readFileSync(lock, "utf8")).pid, child.pid);
        fs.unlinkSync(lock);
        const retried = queue.enqueue(root, require("../../docs/agent-os/example-card.json"), { at: 20, requestId: "atomic-retry-fixture" });
        if (at === "after") assert.equal(retried, committed[1].id);
        const [preserved, submitted] = queue.list(root);
        assert.equal(preserved.id, kept);
        assert.equal(submitted.id, retried);
        assert.equal(queue.list(root).length, 2);
    }));
}

test("priority determines ready order and an internal request ID deduplicates", () => scratch(root => {
    const low = queue.enqueue(root, manifest, { at: 10, priority: 3, requestId: "run-1" });
    const high = queue.enqueue(root, manifest, { at: 11, priority: 0 });
    assert.equal(queue.enqueue(root, manifest, { at: 12, priority: 3, requestId: "run-1" }), low);
    assert.throws(() => queue.enqueue(root, { ...manifest, version: "2.0.0" }, { at: 12, priority: 3, requestId: "run-1" }), { code: "OS_TASK_REQUEST_CONFLICT" });
    assert.equal(queue.claim(root, { worker, at: 12 }).id, high);
    assert.equal(queue.claim(root, { worker, at: 12 }).id, low);
}));

test("a local event moves a future task earlier once without bypassing backoff", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10, readyAt: 1000 });
    assert.equal(queue.requestWake(root, id, "evt-42", 20), true);
    assert.equal(queue.requestWake(root, id, "evt-42", 20), false);
    assert.equal(queue.requestWake(root, id, "evt-43", 21), false);
    const claimed = queue.claim(root, { worker, at: 21 });
    assert.equal(claimed.id, id);
    assert.deepEqual(queue.list(root)[0].lastWake, { id: "evt-42", at: 20, reason: "operator-event" });
    assert.equal(queue.finish(root, id, claimed.lease.token, false, 22), true);
    assert.equal(queue.requestWake(root, id, "evt-44", 23), false);
    assert.equal(queue.claim(root, { worker, at: 23 }), null);
}));

test("review-held validations require an explicit decision before becoming eligible", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10, readyAt: 11, holdForReview: true });
    assert.equal(queue.list(root)[0].status, "blocked");
    assert.equal(queue.claim(root, { worker, at: 20 }), null);
    assert.equal(queue.nextCheck(root), null);
    assert.equal(queue.requestWake(root, id, "other-event", 21), false);
    assert.equal(queue.control(root, id, "resume", 22), false);
    assert.equal(queue.reviewTask(root, id, true, 23), true);
    assert.equal(queue.reviewTask(root, id, false, 24), false);
    assert.equal(queue.claim(root, { worker, at: 25 }).id, id);
    const { review } = queue.list(root).find(row => row.id === id);
    assert.equal(review.decidedAt, 23);
    assert.equal(review.decision, "approved");
    const refused = queue.enqueue(root, manifest, { at: 30, holdForReview: true });
    assert.equal(queue.reviewTask(root, refused, false, 31), true);
    assert.equal(queue.list(root).find(row => row.id === refused).review.decision, "refused");
    const cancelled = queue.enqueue(root, manifest, { at: 32, holdForReview: true });
    assert.equal(queue.control(root, cancelled, "cancel", 33), true);
    assert.equal(queue.list(root).find(row => row.id === cancelled).review.decision, "cancelled");
}));

test("queue data migrates from the previous preview without inventing prior history", () => scratch(root => {
    const id = queue.enqueue(root, manifest, { at: 10 });
    queue.claim(root, { worker, at: 12, leaseMs: 10 });
    const file = path.join(root, "tasks.json");
    const row = JSON.parse(fs.readFileSync(file, "utf8")).tasks[0];
    const { attempts, priorAttemptCount, requestId, priority, requestedReadyAt, lastWake, review, ...legacy } = row;
    const payload = JSON.stringify({ schemaVersion: 1, tasks: [legacy] });
    fs.writeFileSync(file, payload);
    const [preview] = queue.list(root);
    assert.equal(preview.attempts[0].startedAt, null);
    assert.equal(fs.readFileSync(file, "utf8"), payload);
    queue.claim(root, { worker, at: 22 });
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(disk.schemaVersion, 2);
    assert.equal(disk.tasks[0].id, id);
    assert.equal(disk.tasks[0].attempts[0].outcome, "interrupted");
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
    assert.equal(fs.existsSync(restoreMarker(restored.root)), false);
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

test("stores cannot use a directory left with an unfinished restore marker", () => scratch(root => {
    const file = path.join(root, "catalog.json");
    catalog.register(root, manifest, { actor: "fixture", correlationId: "restore-guard" });
    const original = fs.readFileSync(file);
    fs.writeFileSync(restoreMarker(root), "1\n");
    const refused = { code: "OS_STORE_RESTORE_INCOMPLETE" };
    assert.throws(() => catalog.list(root), refused);
    assert.throws(() => queue.enqueue(root, manifest), refused);
    assert.throws(() => notes.read(root), refused);
    assert.throws(() => backup.exportBackup(root, path.join(root, "partial.agent-os-backup.json")), refused);
    assert.deepEqual(fs.readFileSync(file), original);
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
