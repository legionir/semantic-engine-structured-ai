"use strict";

/*
| Console-saved settings survive a restart (plan: settings persistence)
|-----------------------------------------------------------------------
| The override map is the only thing a settings change creates, and it now
| lives in <data home>/settings-overrides.json:
|
|   - set() writes the file, reset() rewrites it without the key;
|   - a fresh load of the config — a restarted process — reads it back
|     over the defaults;
|   - an absent or unreadable file means "no overrides";
|   - fixed settings are never loaded from the file.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "settings-overrides-"));
process.env.STRUCTURED_AI_DATA_HOME = path.join(HOME, "home");
process.env.WORKSPACE_ROOT = fs.mkdtempSync(path.join(HOME, "ws-"));

const REPO = path.resolve(__dirname, "..", "..");
const CONFIG = path.join(REPO, "agent", "config");
const FILE = path.join(process.env.STRUCTURED_AI_DATA_HOME, "settings-overrides.json");

const results = [];


async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}


/* a restarted process: the config family is loaded again from scratch */
function restartedConfig() {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(`${CONFIG}${path.sep}`) || key.endsWith(path.join("projects", "ProjectStore.js"))) {
            delete require.cache[key];
        }
    }
    return require(CONFIG);
}


async function main() {

    await test("set() writes the override to settings-overrides.json", () => {
        const settings = require(CONFIG);
        settings.set("MAX_ITERATIONS", 42);
        assert.equal(settings.get("MAX_ITERATIONS"), 42);
        assert.equal(settings.sourceOf("MAX_ITERATIONS"), "override");
        const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
        assert.equal(raw.MAX_ITERATIONS, 42, "only the override map is written");
        assert.deepEqual(Object.keys(raw), ["MAX_ITERATIONS"], "defaults and environment are not written");
    });

    await test("a fresh load of the config applies the saved override", () => {
        const restarted = restartedConfig();
        assert.equal(restarted.get("MAX_ITERATIONS"), 42, "the value survives the restart");
        assert.equal(restarted.sourceOf("MAX_ITERATIONS"), "override");
    });

    await test("reset() rewrites the file without the key; the default stands", () => {
        const settings = restartedConfig();
        settings.reset("MAX_ITERATIONS");
        assert.equal(settings.get("MAX_ITERATIONS"), 50, "the default again");
        const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
        assert.equal(raw.MAX_ITERATIONS, undefined);
        assert.equal(restartedConfig().get("MAX_ITERATIONS"), 50, "and after another restart too");
    });

    await test("failed writes leave live overrides, disk, and change listeners untouched", () => {
        const settings = require(CONFIG);
        settings.set("MAX_ITERATIONS", 12);
        const original = fs.readFileSync(FILE, "utf8");
        const seen = [];
        const listener = event => seen.push(event);
        settings.bus.on("change", listener);
        const realRename = fs.renameSync;

        try {
            fs.renameSync = (from, to) => {
                if (to === FILE) throw new Error("injected temporary settings failure");
                return realRename(from, to);
            };
            const isFailure = error => error.code === "SETTINGS_PERSIST_FAILED" &&
                error.status === 500 && !error.message.includes("injected");
            assert.throws(() => settings.set("MAX_ITERATIONS", 13), isFailure);
            assert.throws(() => settings.reset("MAX_ITERATIONS"), isFailure);
            assert.equal(settings.get("MAX_ITERATIONS"), 12);
            assert.equal(settings.sourceOf("MAX_ITERATIONS"), "override");
            assert.equal(fs.readFileSync(FILE, "utf8"), original);
            assert.deepEqual(fs.readdirSync(path.dirname(FILE)), [path.basename(FILE)]);
            assert.deepEqual(seen, []);
        } finally {
            fs.renameSync = realRename;
            settings.bus.off("change", listener);
        }
        assert.equal(restartedConfig().get("MAX_ITERATIONS"), 12);
        require(CONFIG).reset("MAX_ITERATIONS");
    });

    await test("an unreadable file means no overrides, and the next change repairs it", () => {
        fs.writeFileSync(FILE, "{not json");
        const settings = restartedConfig();
        assert.equal(settings.get("MAX_ITERATIONS"), 50, "a broken file must not break the defaults");
        settings.set("MAX_ITERATIONS", 7);
        assert.equal(JSON.parse(fs.readFileSync(FILE, "utf8")).MAX_ITERATIONS, 7);
        settings.reset("MAX_ITERATIONS");
    });

    await test("a fixed setting is never loaded from the file", () => {
        fs.writeFileSync(FILE, JSON.stringify({ STRUCTURED_AI_ROOT: "/elsewhere", MAX_ITERATIONS: 9 }));
        const settings = restartedConfig();
        assert.notEqual(settings.get("STRUCTURED_AI_ROOT"), "/elsewhere", "fixed keys are skipped");
        assert.equal(settings.get("MAX_ITERATIONS"), 9, "the rest still loads");
        fs.rmSync(FILE, { force: true });
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    if (passed !== results.length) process.exitCode = 1;
}


main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
