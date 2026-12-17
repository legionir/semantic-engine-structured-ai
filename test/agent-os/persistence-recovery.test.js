"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { stores, manifest } = require("./fixtures/recovery-scenarios");
const backup = require("../../agent/os/Backup");
const queue = require("../../agent/os/TaskStore");
const { restoreMarker } = require("../../agent/os/StoreGuard");
const RunLock = require("../../agent/persistence/RunLock");

const childScript = path.join(__dirname, "fixtures", "crash-preview-recovery.js");
const outcomes = [];

async function test(name, fn) {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "preview durability café-")));
    try {
        await fn(directory);
        outcomes.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        outcomes.push(false);
        console.error(`  FAIL ${name}\n${error.stack}`);
    } finally {
        fs.rmSync(directory, { force: true, recursive: true, maxRetries: 3 });
    }
}

async function interrupt(mode, root, phase, extra, verify) {
    const args = extra ? [childScript, mode, root, phase, extra] : [childScript, mode, root, phase];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const closed = once(child, "close");
    let result;
    try {
        const received = await Promise.race([
            once(child.stdout, "data", { signal: AbortSignal.timeout(7000) }).then(([chunk]) => String(chunk)),
            closed.then(() => { throw new Error(`Fault fixture exited before the checkpoint: ${errors}`); })
        ]);
        assert.match(received, /preview transaction checkpoint/);
        result = verify(child.pid);
    } finally {
        child.kill("SIGKILL");
        await closed;
    }
    assert.ok(child.signalCode === "SIGKILL" || (process.platform === "win32" && Number.isInteger(child.exitCode) && child.exitCode !== 0),
        `fault fixture was not forcibly stopped: ${child.exitCode}/${child.signalCode}`);
    return { pid: child.pid, result };
}

async function main() {
    for (const [name, store] of Object.entries(stores)) {
        for (const phase of ["before", "after"]) {
            await test(`${name}: interruption ${phase} publish keeps a full snapshot and rejects concurrent writes`, async root => {
                store.seed(root);
                const file = path.join(root, store.file);
                const previous = fs.readFileSync(file);
                const expected = phase === "before" ? store.before : store.after;
                const { pid, result: observed } = await interrupt(name, root, phase, undefined, childPid => {
                    assert.equal(RunLock.read(root)?.pid, childPid);
                    assert.deepEqual(store.compare(store.read(root)), expected);
                    const bytes = fs.readFileSync(file);
                    if (phase === "before") assert.deepEqual(bytes, previous);
                    assert.throws(() => store.update(root, phase), { code: "RUN_LOCKED" });
                    return bytes;
                });
                assert.deepEqual(fs.readFileSync(file), observed, "bytes from the last complete commit survive the interruption");
                assert.deepEqual(store.compare(store.read(root)), expected);
                assert.throws(() => store.update(root, phase), { code: "RUN_LOCKED" });
                // The only other writer is the fixture subprocess we just reaped.
                // Actual operators must stop and verify every writer first.
                assert.equal(RunLock.read(root)?.pid, pid);
                fs.unlinkSync(path.join(root, "run.lock"));
                if (phase === "after" && store.replay) {
                    assert.throws(() => store.update(root, phase), { code: store.conflict });
                    assert.deepEqual(fs.readFileSync(file), observed);
                    store.replay(root);
                } else store.update(root, phase);
                assert.deepEqual(store.compare(store.read(root)), store.after);
                if (phase === "after") assert.deepEqual(fs.readFileSync(file), observed, "a recovered retry did not create a second revision or event");
                if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0);
            });
        }
    }

    await test("a real interrupted export is not published and a real interrupted restore stays unusable", async root => {
        const source = path.join(root, "source");
        fs.mkdirSync(source, { mode: 0o700 });
        stores.catalog.seed(source);
        stores.notes.seed(source);
        const id = queue.enqueue(source, manifest);
        const sourceFiles = ["catalog.json", "tasks.json", "notes.json"];
        const original = sourceFiles.map(file => fs.readFileSync(path.join(source, file)));
        const target = path.join(root, "fixture.agent-os-backup.json");
        await interrupt("export", source, "before", target, () => {
            assert.equal(fs.existsSync(target), false, "a staged payload is not the final backup file");
            assert.ok(fs.readdirSync(root).some(name => /^\.agent-os-backup-.+\.tmp$/.test(name)));
        });
        assert.equal(fs.existsSync(target), false);
        const { checksum } = backup.exportBackup(source, target);
        const { result: partial } = await interrupt("restore", root, "before", target, () => {
            const matches = fs.readdirSync(root).filter(name => name.startsWith("agent-os-restored-"));
            assert.equal(matches.length, 1);
            const incomplete = path.join(root, matches[0]);
            assert.ok(fs.existsSync(path.join(incomplete, "catalog.json")));
            assert.equal(fs.existsSync(path.join(incomplete, "tasks.json")), false);
            return incomplete;
        });
        assert.equal(fs.existsSync(restoreMarker(partial)), true);
        for (const read of [stores.catalog.read, queue.read, stores.notes.read]) assert.throws(() => read(partial), { code: "OS_STORE_RESTORE_INCOMPLETE" });
        const restored = backup.restoreBackup(root, target);
        assert.notEqual(restored.root, partial);
        assert.equal(restored.checksum, checksum);
        assert.equal(fs.existsSync(restoreMarker(restored.root)), false);
        assert.equal(fs.existsSync(restoreMarker(partial)), true);
        assert.deepEqual(stores.catalog.read(restored.root), stores.catalog.read(source));
        assert.deepEqual(stores.notes.read(restored.root), stores.notes.read(source));
        assert.deepEqual(queue.read(restored.root), queue.read(source));
        assert.equal(queue.read(restored.root).tasks[0].id, id);
        assert.deepEqual(sourceFiles.map(file => fs.readFileSync(path.join(source, file))), original);
    });

    console.log(`${outcomes.filter(Boolean).length}/${outcomes.length} passed`);
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
