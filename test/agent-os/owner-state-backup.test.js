"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const desktop = require("../../agent/os/OwnerDesktop");
const notes = require("../../agent/os/Notes");
const queue = require("../../agent/os/TaskStore");
const catalog = require("../../agent/os/Catalog");
const RunLock = require("../../agent/persistence/RunLock");
const { seal: sealProjectTuning } = require("../../agent/os/ProjectTuningEncryption");
const { bootApp } = require("../../ci/visual/harness");
const card = require("../../docs/agent-os/example-card.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-owner-backup.js");
const backupModule = path.resolve(__dirname, "../../agent/os/OwnerStateBackup.js");
const noteText = "Notes for the restored synthetic workspace. Café 東京.\u0000";
const title = "private-layout-reference-fixture";
const layout = { spaces: ["space-1", "space-2"], selected: "space-2", pins: [`project:${title}`], windows: [
    { id: "built-in:files", space: "space-2", bounds: { x: 31, y: 40, w: 500, h: 320 }, maximized: false, minimized: false }
] };

function fixture(t) {
    const area = fs.mkdtempSync(path.join(os.tmpdir(), "owner-state-backup café-"));
    const home = path.join(area, "old home"), store = path.join(area, "old catalog"), target = path.join(area, "restores");
    for (const place of [home, store, target]) fs.mkdirSync(place, { mode: 0o700 });
    const oldLayout = desktop.save({ revision: 0, restoreOnSignIn: true, layout }, desktop.atDataHome(home));
    const oldNotes = notes.save(store, { revision: 0, text: noteText });
    catalog.register(store, card, { actor: "fixture", correlationId: "owner-state-fixture" });
    queue.enqueue(store, card);
    const file = path.join(area, "private.agent-os-owner-state.aosenc");
    const key = randomBytes(32);
    t.after(() => { key.fill(0); fs.rmSync(area, { recursive: true, force: true }); });
    const run = (args, input = key) => spawnSync(process.execPath, [cli, ...args, "--key-stdin"], { input, encoding: "utf8", timeout: 8000, windowsHide: true });
    const exportArgs = ["export-state", home, store, file];
    return { area, home, store, target, oldLayout, oldNotes, file, key, run, exportArgs };
}

function okay(result) {
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
}

function blocked(result, code) {
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`^${code}:`));
    assert.equal(result.stdout, "");
}

if (process.platform !== "linux") {
    test("the encrypted combined owner backup is unavailable outside the Linux preview", () => {
        blocked(spawnSync(process.execPath, [cli, "verify-state", "fixture.agent-os-owner-state.aosenc", "--key-stdin"],
            { input: Buffer.alloc(32), encoding: "utf8", timeout: 8000 }), "OS_OWNER_STATE_SEALED_PLATFORM");
    });
} else {
    test("encrypted owner Notes and layout travel together into a clean Core without copying authority", { timeout: 22_000 }, async t => {
        const f = fixture(t);
        const sourcePaths = [path.join(desktop.atDataHome(f.home), "desktop.json"), ...["notes", "catalog", "tasks"].map(name => path.join(f.store, `${name}.json`))];
        const before = sourcePaths.map(file => fs.readFileSync(file));
        const exported = okay(f.run(f.exportArgs));
        const ciphertext = fs.readFileSync(f.file);
        const verify = okay(f.run(["verify-state", f.file]));
        assert.deepEqual(verify, exported);
        assert.deepEqual(verify.contents, { desktopVersion: 1, desktopRevision: 1, notesVersion: 1, notesRevision: 1, restoreOnSignIn: false });
        assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
        for (const marker of [noteText, title, card.id, f.home, f.store]) assert.ok(!ciphertext.includes(marker) && !JSON.stringify(verify).includes(marker));
        blocked(f.run(f.exportArgs), "OS_OWNER_STATE_EXISTS");
        assert.deepEqual(fs.readFileSync(f.file), ciphertext, "an existing encrypted archive never gets replaced");
        const result = okay(f.run(["restore-state", f.target, f.file, "--expect-sha256", verify.checksum]));
        assert.ok(path.relative(f.target, result.dataHome).endsWith(path.sep + "restored"));
        assert.deepEqual(fs.readdirSync(result.dataHome).sort(), ["agent-os-owner", "catalog"]);
        assert.deepEqual(fs.readdirSync(result.catalogDirectory), ["notes.json"]);
        assert.deepEqual(fs.readdirSync(desktop.atDataHome(result.dataHome)), ["desktop.json"]);
        assert.deepEqual(sourcePaths.map(file => fs.readFileSync(file)), before);
        assert.deepEqual(notes.read(result.catalogDirectory), f.oldNotes);
        assert.deepEqual(desktop.read(desktop.atDataHome(result.dataHome)), { ...f.oldLayout, restoreOnSignIn: false });
        assert.equal(catalog.list(result.catalogDirectory).length, 0);
        assert.deepEqual(queue.list(result.catalogDirectory), []);
        const admin = "owner-state-boot-admin-fixture", password = "owner-state-password-fixture";
        const app = await bootApp(admin, { seedDataHome() {
            Object.assign(process.env, { STRUCTURED_AI_DATA_HOME: result.dataHome, AGENT_OS_DECLARATIVE_CATALOG: result.catalogDirectory,
                AGENT_OS_ENABLE_NOTES: "1", AGENT_OS_ENABLE_OWNER_DESKTOP: "1", AGENT_CONSOLE_PASSWORD_REQUIRED: "true", AGENT_CONSOLE_PASSWORD: password });
        } });
        try {
            const call = (pathname, options) => fetch(app.base + pathname, { ...options, signal: AbortSignal.timeout(5000) });
            for (const authentication of [{}, { authorization: `Bearer ${admin}` }]) {
                const denied = await call("/api/agent-os/v1/owner-desktop", { headers: authentication });
                assert.ok([401, 403].includes(denied.status));
                assert.ok(!(await denied.text()).includes(title));
            }
            const login = await call("/auth/login", { method: "POST", headers: { origin: app.base, "content-type": "application/json" }, body: JSON.stringify({ password }) });
            assert.equal(login.status, 200);
            const cookie = login.headers.get("set-cookie").split(";")[0];
            const owner = await call("/api/agent-os/v1/owner-desktop", { headers: { cookie } });
            assert.equal(owner.status, 200);
            const data = await owner.json();
            assert.deepEqual(data.layout, layout);
            assert.equal(data.restoreOnSignIn, false);
            assert.deepEqual(data.targets, { projects: [], cards: [] }, "saved project references are not access grants");
            const note = await call("/api/agent-os/v1/notes", { headers: { authorization: `Bearer ${admin}` } });
            assert.equal(note.status, 200);
            assert.deepEqual(await note.json(), f.oldNotes);
        } finally { await app.close(); }
    });

    test("both writer locks, wrong keys, wrong review, tampering and cross-format archives fail closed", { timeout: 15_000 }, t => {
        const f = fixture(t);
        for (const root of [desktop.atDataHome(f.home), f.store]) {
            const release = RunLock.acquire(root, { owner: "fixture-other-writer" });
            try { blocked(f.run(f.exportArgs), "RUN_LOCKED"); }
            finally { release(); }
            assert.equal(fs.existsSync(f.file), false);
            assert.equal(RunLock.read(f.store), null);
            assert.equal(RunLock.read(desktop.atDataHome(f.home)), null);
        }
        const exported = okay(f.run(f.exportArgs));
        const restore = path => ["restore-state", f.target, path, "--expect-sha256", exported.checksum];
        blocked(f.run(restore(f.file), randomBytes(32)), "OS_OWNER_STATE_SEALED_INVALID");
        blocked(f.run(["restore-state", f.target, f.file, "--expect-sha256", "0".repeat(64)]), "OS_OWNER_STATE_REVIEW");
        blocked(f.run(["verify-state", f.file], Buffer.from("short fixture")), "OS_OWNER_STATE_KEY");
        const changed = path.join(f.area, "changed.agent-os-owner-state.aosenc");
        const bytes = fs.readFileSync(f.file);
        bytes[bytes.length - 1] ^= 1;
        fs.writeFileSync(changed, bytes, { mode: 0o600 });
        blocked(f.run(restore(changed)), "OS_OWNER_STATE_SEALED_INVALID");
        fs.writeFileSync(changed, sealProjectTuning({ fixture: true }, f.key), { mode: 0o600 });
        blocked(f.run(restore(changed)), "OS_OWNER_STATE_SEALED_INVALID");
        assert.deepEqual(fs.readdirSync(f.target), []);
    });

    test("an interrupted restore cannot expose an active half of the paired state", { timeout: 10_000 }, t => {
        const f = fixture(t);
        const { checksum } = okay(f.run(f.exportArgs));
        const driver = `const fs=require('node:fs');
            const rename=fs.renameSync;
            fs.renameSync=(from,to)=>{
                if(require('node:path').basename(from)!=='.staged') return rename(from,to);
                if(process.argv[5]==='after') rename(from,to);
                process.kill(process.pid,'SIGKILL');
            };
            const backup=require(process.argv[1]); backup.restoreState(process.argv[2],process.argv[3],process.argv[4],backup.readOwnerStateKey(0));`;
        const half = spawnSync(process.execPath, ["-e", driver, backupModule, f.target, f.file, checksum], { input: f.key, timeout: 8000 });
        assert.ifError(half.error);
        assert.equal(half.signal, "SIGKILL");
        const [privateStage] = fs.readdirSync(f.target);
        assert.match(privateStage, /^agent-os-owner-state-/);
        const reservation = path.join(f.target, privateStage);
        assert.equal(fs.statSync(reservation).mode & 0o777, 0o700);
        assert.deepEqual(fs.readdirSync(reservation), [".staged"]);
        const finished = spawnSync(process.execPath, ["-e", driver, backupModule, f.target, f.file, checksum, "after"], { input: f.key, timeout: 8000 });
        assert.ifError(finished.error);
        assert.equal(finished.signal, "SIGKILL");
        const [newReservation] = fs.readdirSync(f.target).filter(name => name !== privateStage);
        const completed = path.join(f.target, newReservation, "restored");
        assert.deepEqual(notes.read(path.join(completed, "catalog")), f.oldNotes);
        assert.deepEqual(desktop.read(desktop.atDataHome(completed)), { ...f.oldLayout, restoreOnSignIn: false });
        const fresh = okay(f.run(["restore-state", f.target, f.file, "--expect-sha256", checksum]));
        assert.notEqual(path.dirname(fresh.dataHome), reservation);
        assert.deepEqual(notes.read(fresh.catalogDirectory), f.oldNotes);
        assert.equal(desktop.read(desktop.atDataHome(fresh.dataHome)).restoreOnSignIn, false);
    });
}
