"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { stores, manifest, serviceUpgrade } = require("./fixtures/recovery-scenarios");
const backup = require("../../agent/os/Backup");
const ownerBackup = require("../../agent/os/OwnerLayoutBackup");
const { atDataHome } = require("../../agent/os/OwnerDesktop");
const queue = require("../../agent/os/TaskStore");
const { restoreMarker } = require("../../agent/os/StoreGuard");
const catalog = require("../../agent/os/Catalog");
const { registry } = require("../../agent/os/RegistryView");
const { cards } = require("../../agent/os/CatalogView");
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
        result = await verify(child.pid);
    } finally {
        child.kill("SIGKILL");
        await closed;
    }
    assert.ok(child.signalCode === "SIGKILL" || (process.platform === "win32" && Number.isInteger(child.exitCode) && child.exitCode !== 0),
        `fault fixture was not forcibly stopped: ${child.exitCode}/${child.signalCode}`);
    return { pid: child.pid, result };
}

async function verifyServiceSnapshot(root, { rollback, published, priorEvents }) {
    const { provider, replacement, consumers, otherProvider, otherConsumer } = serviceUpgrade;
    const upgraded = published !== rollback;
    const active = upgraded ? replacement : provider;
    const previous = upgraded ? provider : null;
    const { packages, events } = stores.catalog.read(root);
    const producer = packages.find(row => row.active.id === provider.id);
    assert.deepEqual(producer.active, active);
    assert.deepEqual(producer.previous, previous);
    assert.deepEqual(events.slice(0, priorEvents.length), priorEvents);
    assert.deepEqual(events.slice(priorEvents.length).map(event => [event.name, event.payload]), published ?
        [[rollback ? "os.package.rolled-back.v1" : "os.package.updated.v1", { packageId: provider.id, version: active.version }]] : []);

    const view = await cards(root, 0, 20);
    for (const item of consumers) {
        const row = packages.find(candidate => candidate.active.id === item.id);
        assert.deepEqual(row.active, item);
        assert.equal(row.serviceGrant?.serviceId ?? null, published ? null : provider.id);
        const card = view.cards.find(candidate => candidate.id === item.id);
        assert.equal(card.status, published ? "access-required" : "installed");
        assert.equal(card.body, published ? null : active.view.body);
    }
    const independent = view.cards.find(row => row.id === otherConsumer.id);
    assert.equal(independent.status, "installed");
    assert.equal(independent.body, otherProvider.view.body);
}

async function interruptedServiceUpgrade(root, mode, phase) {
    const rollback = mode.endsWith("rollback"), guarded = mode.startsWith("guarded-"), reviewed = mode === "reviewed-service-rollback";
    const published = phase === "after";
    serviceUpgrade.seed(root, rollback);
    const file = path.join(root, stores.catalog.file);
    const old = fs.readFileSync(file);
    const { events: priorEvents } = stores.catalog.read(root);
    const verify = current => verifyServiceSnapshot(root, { rollback, published: current, priorEvents });
    const expected = reviewed ? catalog.previewRollback(root, serviceUpgrade.replacement).reviewSha256 :
        guarded ? registry(root, { q: serviceUpgrade.provider.id, scope: "system" }).packages[0].lifecycleEventId : undefined;
    if (guarded || reviewed) assert.ok(expected);
    const act = () => serviceUpgrade.act(root, rollback, reviewed ? { expectedReview: expected } : { expectedLifecycle: expected });
    const { pid, result: committed } = await interrupt(mode, root, phase, expected, async writer => {
        assert.equal(RunLock.read(root)?.pid, writer);
        await verify(published);
        assert.throws(act, { code: "RUN_LOCKED" });
        return fs.readFileSync(file);
    });
    if (!published) assert.deepEqual(committed, old);
    assert.deepEqual(fs.readFileSync(file), committed);
    await verify(published);
    assert.throws(act, { code: "RUN_LOCKED" });
    // The test owns this disposable store and the only writer was reaped.
    assert.equal(RunLock.read(root)?.pid, pid);
    fs.unlinkSync(path.join(root, "run.lock"));
    const inode = fs.statSync(file).ino;
    if (published && rollback) assert.throws(act, { code: "OS_PACKAGE_CONFLICT" });
    else if (rollback) assert.deepEqual(act(), serviceUpgrade.provider);
    else assert.equal(act(), published ? "unchanged" : "updated");
    await verify(true);
    if (published) {
        assert.deepEqual(fs.readFileSync(file), committed);
        if (process.platform !== "win32") assert.equal(fs.statSync(file).ino, inode, "reconciliation does not republish the file");
    }
    const [first, second] = serviceUpgrade.consumers;
    catalog.serviceAccess(root, first, true, { actor: "local-fixture", correlationId: "explicit-reconciliation" });
    const view = await cards(root, 0, 20);
    assert.equal(view.cards.find(row => row.id === first.id).body, (rollback ? serviceUpgrade.provider : serviceUpgrade.replacement).view.body);
    assert.equal(view.cards.find(row => row.id === second.id).body, null);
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

    for (const mode of ["service-update", "service-rollback", "guarded-service-update", "guarded-service-rollback", "reviewed-service-rollback"]) {
        for (const phase of ["before", "after"]) {
            await test(`${mode}: cut ${phase} publish reconciles the version, audit and bound consumers together`,
                root => interruptedServiceUpgrade(root, mode, phase));
        }
    }

    for (const mode of ["static-install", "guarded-remove", "guarded-disable"]) {
        for (const phase of ["before", "after"]) {
            await test(`${mode}: cut ${phase} publish keeps registry, audit and data consistent`, async root => {
                const { provider, consumers: [consumer] } = serviceUpgrade;
                const meta = { actor: "local-fixture", correlationId: "adopt-install-transaction" };
                const remove = mode === "guarded-remove", disable = mode === "guarded-disable";
                const published = phase === "after";
                const catalogPath = path.join(root, "catalog.json");
                const notePath = path.join(root, "notes.json");
                stores.notes.seed(root);
                const note = fs.readFileSync(notePath);
                catalog.register(root, consumer, meta);
                if (remove || disable) {
                    catalog.register(root, provider, meta);
                    catalog.serviceAccess(root, consumer, true, meta);
                }
                const before = stores.catalog.read(root).events;
                const revision = registry(root, { q: provider.id }).packages[0]?.lifecycleEventId;
                if (remove || disable) assert.ok(revision);
                const operation = () => {
                    if (remove) return catalog.remove(root, provider, meta, { expectedLifecycle: revision });
                    if (disable) return catalog.setEnabled(root, provider, false, meta, { expectedLifecycle: revision });
                    return catalog.register(root, provider, meta);
                };
                const inspect = didPublish => {
                    const { packages, events } = stores.catalog.read(root);
                    const installed = packages.find(row => row.active.id === provider.id);
                    assert.equal(Boolean(installed), disable || remove !== didPublish);
                    if (disable) assert.equal(installed.enabled, !didPublish);
                    const dependent = packages.find(row => row.active.id === consumer.id);
                    assert.equal(dependent.serviceGrant?.serviceId ?? null, (remove || disable) && !didPublish ? provider.id : null);
                    assert.deepEqual(events.slice(0, before.length), before);
                    assert.deepEqual(events.slice(before.length).map(row => row.name), didPublish ? [remove ? "os.package.removed.v1" : disable ? "os.package.disabled.v1" : "os.package.registered.v1"] : []);
                    assert.deepEqual(fs.readFileSync(notePath), note);
                };
                const { pid, result } = await interrupt(mode, root, phase, revision, owner => {
                    assert.equal(RunLock.read(root)?.pid, owner);
                    inspect(published);
                    assert.throws(operation, { code: "RUN_LOCKED" });
                    return fs.readFileSync(catalogPath);
                });
                assert.deepEqual(fs.readFileSync(catalogPath), result);
                assert.equal(RunLock.read(root)?.pid, pid);
                fs.unlinkSync(path.join(root, "run.lock"));
                assert.equal(operation(), remove ? !published : published ? "unchanged" : disable ? "disabled" : "registered");
                inspect(true);
                if (published) assert.deepEqual(fs.readFileSync(catalogPath), result);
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

    await test("a restored directory becomes readable only at the verified publication marker", async root => {
        const source = path.join(root, "source");
        fs.mkdirSync(source, { mode: 0o700 });
        stores.catalog.seed(source);
        stores.notes.seed(source);
        queue.enqueue(source, manifest);
        const target = path.join(root, "fixture.agent-os-backup.json");
        const { checksum } = backup.exportBackup(source, target);
        const already = new Set();
        for (const phase of ["before", "after"]) {
            const { result: restored } = await interrupt("restore-commit", root, phase, target, () => {
                const name = fs.readdirSync(root).find(name => name.startsWith("agent-os-restored-") && !already.has(name));
                assert.ok(name);
                already.add(name);
                const candidate = path.join(root, name);
                for (const file of ["catalog.json", "tasks.json", "notes.json"]) assert.ok(fs.statSync(path.join(candidate, file)).isFile());
                assert.equal(fs.existsSync(restoreMarker(candidate)), phase === "before");
                return candidate;
            });
            for (const read of [stores.catalog.read, queue.read, stores.notes.read]) {
                if (phase === "before") assert.throws(() => read(restored), { code: "OS_STORE_RESTORE_INCOMPLETE" });
                else assert.deepEqual(read(restored), read(source));
            }
        }
        assert.equal(backup.verifyBackup(target).checksum, checksum);
    });

    await test("verification is read-only, lists component versions, and rejects corrupt or future input", async root => {
        const source = path.join(root, "source");
        fs.mkdirSync(source, { mode: 0o700 });
        stores.catalog.seed(source);
        stores.notes.seed(source);
        queue.enqueue(source, manifest);
        const target = path.join(root, "fixture.agent-os-backup.json");
        const { checksum } = backup.exportBackup(source, target);
        const original = fs.readFileSync(target);
        const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
        const checked = JSON.parse(execFileSync(process.execPath, [cli, source, "verify-backup", target], { encoding: "utf8", timeout: 8000 }));
        assert.deepEqual(checked, { bundleVersion: 1, checksum, fileSha256: createHash("sha256").update(original).digest("hex"), contents: { catalogVersion: 1, queueVersion: 3, notesVersion: 1 } });
        assert.deepEqual(fs.readFileSync(target), original);
        assert.throws(() => backup.exportBackup(source, target), { code: "EEXIST" });
        assert.deepEqual(fs.readFileSync(target), original);
        const enc = payload => JSON.stringify({ payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") });
        const { payload } = JSON.parse(original);
        const prior = { ...payload };
        delete prior.notes;
        const priorPath = path.join(root, "prior.agent-os-backup.json");
        fs.writeFileSync(priorPath, enc(prior));
        assert.equal(backup.verifyBackup(priorPath).contents.notesVersion, null);
        const bad = path.join(root, "bad.agent-os-backup.json");
        for (const bytes of [original.subarray(0, 50), enc({ ...payload, bundleVersion: 2 }), enc({ ...payload, unexpected: true }),
            JSON.stringify({ payload, sha256: "0".repeat(64) })]) {
            fs.writeFileSync(bad, bytes);
            assert.throws(() => backup.verifyBackup(bad), { code: "OS_BACKUP_INVALID" });
            assert.throws(() => backup.restoreBackup(root, bad), { code: "OS_BACKUP_INVALID" });
            assert.ok(!fs.readdirSync(root).some(name => name.startsWith("agent-os-restored-")));
        }
    });

    await test("readback catches a modified staged file before any restore can open it", async root => {
        const source = path.join(root, "source");
        fs.mkdirSync(source, { mode: 0o700 });
        stores.catalog.seed(source);
        stores.notes.seed(source);
        queue.enqueue(source, manifest);
        const target = path.join(root, "fixture.agent-os-backup.json");
        const { checksum } = backup.exportBackup(source, target);
        const rename = fs.renameSync;
        let checked = false;
        fs.renameSync = (from, targetFile) => {
            rename(from, targetFile);
            if (path.basename(targetFile) !== "tasks.json") return;
            const staging = path.dirname(targetFile);
            const changed = fs.readFileSync(targetFile, "utf8").replace('"queued"', '"paused"');
            assert.ok(changed.includes('"paused"'));
            fs.writeFileSync(targetFile, changed);
            assert.throws(() => queue.read(staging), { code: "OS_STORE_RESTORE_INCOMPLETE" });
            checked = true;
        };
        try { assert.throws(() => backup.restoreBackup(root, target), { code: "OS_BACKUP_READBACK" }); }
        finally { fs.renameSync = rename; }
        assert.equal(checked, true);
        assert.ok(!fs.readdirSync(root).some(name => name.startsWith("agent-os-restored-")));
        assert.equal(backup.verifyBackup(target).checksum, checksum);
        assert.equal(queue.read(source).tasks[0].status, "queued");
    });

    await test("separate owner layout export/verify/restore retains the exact usable state without activating it", async root => {
        const sourceHome = path.join(root, "source home");
        const source = atDataHome(sourceHome);
        const archive = path.join(root, "owner.agent-os-owner-backup.json");
        assert.throws(() => ownerBackup.exportLayout(sourceHome, archive), { code: "OS_OWNER_LAYOUT_NOT_SAVED" });
        assert.equal(fs.existsSync(archive), false);
        stores.owner.seed(source);
        stores.owner.update(source);
        const prior = fs.readFileSync(path.join(source, "desktop.json"));
        const cli = path.resolve(__dirname, "../../bin/agent-os-owner-backup.js");
        const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 8000 }));
        const { checksum } = run("export", sourceHome, archive);
        const bytes = fs.readFileSync(archive);
        const fingerprint = { format: "agent-os-owner-desktop", bundleVersion: 1, checksum, fileSha256: createHash("sha256").update(bytes).digest("hex"), desktopVersion: 1, revision: 2 };
        assert.deepEqual(run("verify", archive), fingerprint);
        assert.throws(() => ownerBackup.exportLayout(sourceHome, archive), { code: "EEXIST" });
        assert.deepEqual(fs.readFileSync(archive), bytes);
        assert.throws(() => backup.verifyBackup(archive), { code: "OS_BACKUP_INVALID" });
        const restored = run("restore", root, archive);
        const { dataHome, ...summary } = restored;
        assert.deepEqual(summary, fingerprint);
        assert.notEqual(dataHome, sourceHome);
        assert.deepEqual(fs.readdirSync(dataHome), ["agent-os-owner"]);
        assert.deepEqual(fs.readFileSync(path.join(atDataHome(dataHome), "desktop.json")), prior);
        assert.deepEqual(fs.readFileSync(path.join(source, "desktop.json")), prior);
        assert.deepEqual(stores.owner.read(atDataHome(dataHome)), stores.owner.read(source));
        if (process.platform !== "win32") {
            for (const name of [archive, dataHome, atDataHome(dataHome), path.join(atDataHome(dataHome), "desktop.json")]) assert.equal(fs.statSync(name).mode & 0o077, 0);
        }
        const { payload } = JSON.parse(bytes);
        const future = { ...payload, desktop: { ...payload.desktop, schemaVersion: 2 } };
        const invalidArchive = path.join(root, "invalid.agent-os-owner-backup.json");
        const dirs = () => fs.readdirSync(root).filter(name => name.startsWith("agent-os-restored-layout-"));
        const only = dirs();
        for (const invalid of [bytes.subarray(0, 50), Buffer.alloc(20 * 1024), JSON.stringify({ payload: future,
            sha256: createHash("sha256").update(JSON.stringify(future)).digest("hex") })]) {
            fs.writeFileSync(invalidArchive, invalid);
            assert.throws(() => ownerBackup.verifyLayout(invalidArchive), { code: "OS_BACKUP_INVALID" });
            assert.throws(() => ownerBackup.restoreLayout(root, invalidArchive), { code: "OS_BACKUP_INVALID" });
            assert.deepEqual(dirs(), only);
        }
    });

    await test("an owner restore only appears to the Core after the checked directory publish", async root => {
        const sourceHome = path.join(root, "source");
        const source = atDataHome(sourceHome);
        stores.owner.seed(source);
        const target = path.join(root, "test.agent-os-owner-backup.json");
        ownerBackup.exportLayout(sourceHome, target);
        const used = new Set();
        for (const phase of ["before", "after"]) {
            const { result } = await interrupt("restore-owner", root, phase, target, () => {
                const name = fs.readdirSync(root).find(item => item.startsWith("agent-os-restored-layout-") && !used.has(item));
                assert.ok(name);
                used.add(name);
                const restored = atDataHome(path.join(root, name));
                assert.equal(fs.existsSync(restored), phase === "after");
                return restored;
            });
            const read = stores.owner.read(result);
            if (phase === "before") assert.equal(read.revision, 0);
            else assert.deepEqual(read, stores.owner.read(source));
        }
    });

    await test("owner restore never publishes a changed staging file", async root => {
        const sourceHome = path.join(root, "source");
        const source = atDataHome(sourceHome);
        stores.owner.seed(source);
        const file = path.join(root, "test.agent-os-owner-backup.json");
        ownerBackup.exportLayout(sourceHome, file);
        const saved = stores.owner.read(source);
        const rename = fs.renameSync;
        let changed = false;
        fs.renameSync = (from, target) => {
            rename(from, target);
            if (path.basename(target) !== "desktop.json") return;
            const data = fs.readFileSync(target, "utf8").replace('"revision":1', '"revision":2');
            assert.match(data, /"revision":2/);
            fs.writeFileSync(target, data);
            changed = true;
        };
        try { assert.throws(() => ownerBackup.restoreLayout(root, file), { code: "OS_BACKUP_READBACK" }); }
        finally { fs.renameSync = rename; }
        assert.equal(changed, true);
        assert.equal(fs.readdirSync(root).some(name => name.startsWith("agent-os-restored-layout-")), false);
        assert.deepEqual(stores.owner.read(source), saved);
    });

    console.log(`${outcomes.filter(Boolean).length}/${outcomes.length} passed`);
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
