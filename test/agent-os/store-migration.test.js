"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { runMigration } = require("../../agent/os/StoreMigration");
const { restoreMarker } = require("../../agent/os/StoreGuard");
const catalog = require("../../agent/os/PlatformStore");
const queue = require("../../agent/os/TaskStore");
const manifest = require("../../docs/agent-os/example-manifest.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const migrationModule = require.resolve("../../agent/os/StoreMigration");
const atomicModule = require.resolve("../../agent/persistence/AtomicFile");

const id = "4ced9db0-93c8-49d3-a315-4dccbd81c07c";
const legacyTask = { id, kind: "validate-manifest", manifest, status: "completed", createdAt: 1, readyAt: 4,
    updatedAt: 8, result: "manifest-valid", attempt: 2, lease: null };
const beforeCatalog = Buffer.from(JSON.stringify({ schemaVersion: 0, manifests: [manifest] }, null, 2));
const beforeQueue = Buffer.from(JSON.stringify({ schemaVersion: 1, tasks: [legacyTask] }, null, 2));
const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const file = (root, name) => path.join(root, name);
const read = (root, name) => fs.readFileSync(file(root, name));
const json = (root, name) => JSON.parse(read(root, name));
const exists = (root, name) => fs.existsSync(file(root, name));

async function scratch(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migration fixture café-"));
    try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function seed(root) {
    fs.writeFileSync(file(root, "catalog.json"), beforeCatalog);
    fs.writeFileSync(file(root, "tasks.json"), beforeQueue);
    fs.writeFileSync(file(root, "neighbor.txt"), "An unrelated store");
}

function verifyUpgrade(root) {
    assert.deepEqual(read(root, "catalog.json.before-v1"), beforeCatalog);
    assert.deepEqual(read(root, "tasks.json.before-v3"), beforeQueue);
    assert.equal(read(root, "neighbor.txt").toString(), "An unrelated store");
    assert.equal(json(root, "catalog.json").schemaVersion, 1);
    assert.equal(json(root, "tasks.json").schemaVersion, 3);
    assert.deepEqual(catalog.read(root).packages[0].active, manifest);
    const [migrated] = queue.read(root).tasks;
    for (const [key, original] of Object.entries(legacyTask)) assert.deepEqual(migrated[key], original);
    assert.equal(migrated.priorAttemptCount, 2);
    assert.deepEqual(migrated.attempts, []);
    assert.deepEqual(migrated.retryPolicy, { maxAttempts: 4, baseMs: 500, maxMs: 2000 });
    if (process.platform !== "win32") {
        for (const backup of ["catalog.json.before-v1", "tasks.json.before-v3"]) {
            assert.equal(fs.statSync(file(root, backup)).mode & 0o777, 0o600);
        }
    }
}

function execute(root, ...args) {
    const result = spawnSync(process.execPath, [cli, root, "migrate", ...args], { encoding: "utf8", timeout: 7000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return JSON.parse(result.stdout);
}

test("empty preview can be planned without creating a path and initialized once", root => {
    const missing = file(root, "new-store");
    const preview = execute(missing);
    assert.equal(preview.applied, false);
    assert.deepEqual(preview.stores.map(row => [row.from, row.to, row.action]), [[null, 1, "initialize"], [null, 3, "initialize"]]);
    assert.equal(fs.existsSync(missing), false);
    assert.equal(execute(missing, "--apply").applied, true);
    assert.deepEqual(catalog.read(missing), { schemaVersion: 1, packages: [], events: [] });
    assert.deepEqual(queue.list(missing), []);
    const bytes = [read(missing, "catalog.json"), read(missing, "tasks.json")];
    const before = fs.statSync(file(missing, "catalog.json"));
    assert.deepEqual(execute(missing, "--apply").stores.map(row => row.action), ["unchanged", "unchanged"]);
    assert.deepEqual([read(missing, "catalog.json"), read(missing, "tasks.json")], bytes);
    assert.equal(fs.statSync(file(missing, "catalog.json")).mtimeMs, before.mtimeMs);
});

test("known preview snapshots migrate without deleting or reinterpreting historical records", root => {
    seed(root);
    assert.deepEqual(execute(root).stores.map(row => [row.from, row.to, row.action]), [[0, 1, "upgrade"], [1, 3, "upgrade"]]);
    assert.deepEqual(read(root, "catalog.json"), beforeCatalog);
    assert.deepEqual(read(root, "tasks.json"), beforeQueue);
    assert.equal(exists(root, "catalog.json.before-v1"), false);
    execute(root, "--apply");
    verifyUpgrade(root);
    assert.deepEqual(execute(root, "--apply").stores.map(row => row.action), ["unchanged", "unchanged"]);
    verifyUpgrade(root);
});

test("v2 migration preserves exact prior bytes and recorded schedule and attempts", root => {
    const id = queue.enqueue(root, manifest, { at: 10, priority: 0, requestId: "v2-request" });
    const claimed = queue.claim(root, { worker: "fixture-worker", at: 10 });
    queue.finish(root, id, claimed.lease.token, false, 12);
    const { retryPolicy, ...oldTask } = json(root, "tasks.json").tasks[0];
    const oldBytes = Buffer.from(JSON.stringify({ schemaVersion: 2, tasks: [oldTask] }, null, 2));
    fs.writeFileSync(file(root, "tasks.json"), oldBytes);
    fs.writeFileSync(file(root, "tasks.json.before-v2"), beforeQueue);
    assert.deepEqual(runMigration(root).stores[1], {
        file: "tasks.json", from: 2, to: 3, action: "upgrade", snapshot: "tasks.json.before-v3"
    });
    assert.deepEqual(read(root, "tasks.json"), oldBytes);
    runMigration(root, { apply: true });
    assert.deepEqual(read(root, "tasks.json.before-v3"), oldBytes);
    assert.deepEqual(read(root, "tasks.json.before-v2"), beforeQueue);
    assert.deepEqual(json(root, "tasks.json"), { schemaVersion: 3, tasks: [{ ...oldTask, retryPolicy }] });
    assert.equal(queue.nextCheck(root), 512);
});

test("invalid second store, unknown versions and conflicting backups do not start any upgrade", root => {
    seed(root);
    fs.writeFileSync(file(root, "tasks.json"), '{"schemaVersion":99,"tasks":[]}');
    assert.throws(() => runMigration(root, { apply: true }), { code: "OS_MIGRATION_VERSION" });
    assert.deepEqual(read(root, "catalog.json"), beforeCatalog);
    assert.equal(exists(root, "catalog.json.before-v1"), false);
    fs.writeFileSync(file(root, "tasks.json"), '{"schemaVersion":1,"tasks":[{}]}');
    assert.throws(() => runMigration(root, { apply: true }), { code: "OS_TASK_STORE_INVALID" });
    fs.writeFileSync(file(root, "tasks.json"), beforeQueue);
    fs.writeFileSync(file(root, "tasks.json.before-v3"), "original archive belongs to a different snapshot");
    assert.throws(() => runMigration(root, { apply: true }), { code: "OS_MIGRATION_SNAPSHOT_CONFLICT" });
    assert.equal(exists(root, "catalog.json.before-v1"), false);
    assert.deepEqual(read(root, "catalog.json"), beforeCatalog);
    assert.deepEqual(read(root, "tasks.json"), beforeQueue);
    assert.equal(exists(root, "run.lock"), false);
});

test("unfinished restore and active run both refuse an upgrade", root => {
    seed(root);
    fs.writeFileSync(restoreMarker(root), "1\n");
    assert.throws(() => runMigration(root, { apply: true }), { code: "OS_STORE_RESTORE_INCOMPLETE" });
    fs.unlinkSync(restoreMarker(root));
    const running = { ...legacyTask, status: "running", result: null, lease: { worker: "local-worker", token: id, until: 20 } };
    fs.writeFileSync(file(root, "tasks.json"), JSON.stringify({ schemaVersion: 1, tasks: [running] }));
    assert.equal(runMigration(root).blockedBy, "OS_MIGRATION_ACTIVE");
    assert.throws(() => runMigration(root, { apply: true }), { code: "OS_MIGRATION_ACTIVE" });
    assert.equal(exists(root, "catalog.json.before-v1"), false);
    assert.deepEqual(read(root, "catalog.json"), beforeCatalog);
    assert.equal(json(root, "tasks.json").tasks[0].status, "running");
});

for (const phase of ["before", "after"]) {
    test(`abrupt exit ${phase} queue rename leaves complete snapshots; retry finishes safely`, async root => {
        seed(root);
        const child = spawn(process.execPath, ["-e", `
            const atomic = require(process.argv[2]);
            const real = atomic.writeFile;
            atomic.writeFile = (file, ...args) => {
                if (!file.endsWith("tasks.json")) return real(file, ...args);
                const fs = require("node:fs");
                const rename = fs.renameSync;
                fs.renameSync = (from, to) => {
                    if (process.argv[4] === "after") rename(from, to);
                    fs.writeSync(1, "migration checkpoint\\n");
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
                };
                return real(file, ...args);
            };
            require(process.argv[3]).runMigration(process.argv[1], { apply: true });
        `, root, atomicModule, migrationModule, phase], { stdio: ["ignore", "pipe", "pipe"] });
        const closed = once(child, "close");
        let stderr = "";
        child.stderr.on("data", data => { stderr += String(data); });
        try {
            const [checkpoint] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
            assert.match(String(checkpoint), /migration checkpoint/);
            assert.equal(JSON.parse(read(root, "run.lock")).pid, child.pid);
            assert.throws(() => runMigration(root, { apply: true }), { code: "RUN_LOCKED" });
        } finally {
            child.kill("SIGKILL");
            const [code, signal] = await closed;
            assert.equal(code, null, stderr);
            assert.equal(signal, "SIGKILL", stderr);
        }
        assert.deepEqual(catalog.read(root).packages[0].active, manifest);
        assert.equal(json(root, "catalog.json").schemaVersion, 1);
        assert.equal(json(root, "tasks.json").schemaVersion, phase === "before" ? 1 : 3);
        assert.equal(queue.list(root)[0].id, id);
        assert.deepEqual(read(root, "catalog.json.before-v1"), beforeCatalog);
        assert.deepEqual(read(root, "tasks.json.before-v3"), beforeQueue);
        assert.throws(() => runMigration(root, { apply: true }), { code: "RUN_LOCKED" });
        // Only the local fixture child used this directory, and spawnSync
        // verified its exit. On a real store use the existing recovery runbook.
        fs.unlinkSync(file(root, "run.lock"));
        const changes = runMigration(root, { apply: true });
        assert.deepEqual(changes.stores.map(row => row.action), ["unchanged", phase === "before" ? "upgrade" : "unchanged"]);
        verifyUpgrade(root);
    });
}

async function main() {
    for (const [name, fn] of cases) {
        await scratch(fn);
        console.log(`OK ${name}`);
    }
    console.log(`${cases.length}/${cases.length} passed`);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
