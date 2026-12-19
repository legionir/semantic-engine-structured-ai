"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const repo = process.argv[2] ? fs.realpathSync(process.argv[2]) : path.resolve(__dirname, "../..");

test("the real per-process settings writer can finish already-admitted project mirrors", async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-mirror-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const data = path.join(home, "data");
    Object.assign(process.env, { AGENT_ENV_FILE: "none", WORKSPACE_ROOT: home, STRUCTURED_AI_DATA_HOME: data,
        STRUCTURED_AI_TRUST_FILE: path.join(home, "trust.json"), PROJECT_FILE_ENABLED: "1", LOG_FILE_ENABLED: "0" });
    const settings = require(path.join(repo, "agent/config"));
    const profiles = require(path.join(repo, "agent/projects/WorkspaceProfile"));
    const { registry } = require(path.join(repo, "agent/projects"));
    const { logs } = require(path.join(repo, "agent/runtime/LogStore"));
    const setup = name => {
        const rootPath = path.join(home, name);
        fs.mkdirSync(rootPath, { mode: 0o700 });
        const { id } = registry().register({ rootPath });
        return { id, file: profiles.overlayFor(id).centralFile };
    };
    const a = setup("alpha"), b = setup("beta");
    const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

    await t.test("drain keeps the captured target, coalesces settings and is not an admission lock", () => {
        profiles.openProject(a.id);
        settings.set("KEEP_RECENT_EXCHANGES", 5);
        settings.set("KEEP_RECENT_EXCHANGES", 6);
        settings.set("AGENT_VERBOSE", false);
        profiles.openProject(b.id);
        settings.set("KEEP_RECENT_EXCHANGES", 8);
        assert.equal(read(a.file).settings.KEEP_RECENT_EXCHANGES, undefined);
        assert.equal(read(b.file).settings.KEEP_RECENT_EXCHANGES, undefined);
        assert.equal(read(path.join(data, "settings-overrides.json")).KEEP_RECENT_EXCHANGES, 8, "Global already committed");
        assert.equal(profiles.flushPendingProjectMirrors(), 2);
        assert.deepEqual(read(a.file).settings, { KEEP_RECENT_EXCHANGES: 6, AGENT_VERBOSE: false });
        assert.deepEqual(read(b.file).settings, { KEEP_RECENT_EXCHANGES: 8 });
        const stamps = [a, b].map(({ file }) => fs.statSync(file, { bigint: true }).ino);
        assert.equal(profiles.flushPendingProjectMirrors(), 0);
        assert.deepEqual([a, b].map(({ file }) => fs.statSync(file, { bigint: true }).ino), stamps);
        settings.reset("KEEP_RECENT_EXCHANGES");
        assert.equal(profiles.flushPendingProjectMirrors(), 1);
        assert.deepEqual(read(b.file).settings, {});
        assert.equal(read(a.file).settings.KEEP_RECENT_EXCHANGES, 6);
    });

    await t.test("an earlier normal-timer failure cannot be mistaken for an empty successful drain", { timeout: 4000 }, async () => {
        fs.unlinkSync(b.file);
        fs.mkdirSync(b.file, { mode: 0o700 });
        const warning = once(logs, "entry", { signal: AbortSignal.timeout(3000) });
        settings.set("KEEP_RECENT_EXCHANGES", 9);
        // The production timer is unref'ed. Keep the event loop alive while
        // awaiting the real warning rather than guessing a sleep interval.
        const hold = setInterval(() => {}, 1000);
        try {
            const [entry] = await warning;
            assert.equal(entry.source, "settings");
            assert.equal(entry.message, "Could not write the legacy project settings mirror. The Global change remains saved.");
        } finally { clearInterval(hold); }
        assert.equal(read(path.join(data, "settings-overrides.json")).KEEP_RECENT_EXCHANGES, 9);
        assert.ok(fs.statSync(b.file).isDirectory());
        for (let attempt = 0; attempt < 2; attempt++) {
            assert.throws(profiles.flushPendingProjectMirrors, { code: "PROJECT_MIRROR_INCOMPLETE",
                message: "A legacy project settings mirror did not complete. Global settings may already be saved." });
        }
    });
});
