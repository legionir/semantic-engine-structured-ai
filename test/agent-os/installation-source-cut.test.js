"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { test } = require("node:test");
const { bindings, workspace, home, central, floor, overrides, registry, readJson } = require("./fixtures/installation-source-cut");
const worker = path.join(__dirname, "fixtures", "installation-source-cut.js");
const ids = Object.keys(bindings);
const [alpha, beta] = ids;

function writer(t, role, top, tree) {
    const child = fork(worker, [role, top], { cwd: top, execArgv: [], env: {
        HOME: path.join(top, "home"), AGENT_ENV_FILE: "none", PROJECT_FILE_ENABLED: "1", LOG_FILE_ENABLED: "0",
        STRUCTURED_AI_ROOT: path.join(top, "system"), STRUCTURED_AI_DATA_HOME: home(tree), STRUCTURED_AI_TRUST_FILE: path.join(top, "trust.json"),
        PROJECTS_ROOT: path.join(top, "managed"), WORKSPACE_ROOT: workspace(tree, alpha)
    }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const exited = once(child, "close");
    // The exit promise is also awaited explicitly on the happy path. On a
    // failure, terminate and reap only this test's child before removing files.
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
    });
    return {
        async command(name) {
            const reply = Promise.race([once(child, "message", { signal: AbortSignal.timeout(3000) }),
                exited.then(() => { throw new Error("Fixture writer exited before acknowledgement."); })]);
            child.send(name);
            return (await reply)[0];
        },
        async stop() {
            child.send("stop");
            assert.deepEqual(await exited, [0, null]);
        },
        exitedCleanly() { return child.exitCode === 0 && child.signalCode === null; }
    };
}

const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const bodyBytes = tree => [overrides(tree), registry(tree), central(tree, alpha), floor(tree, alpha), floor(tree, beta)].map(file => fs.readFileSync(file));

test("a synthetic source cut waits for both writers, then projects only from a complete separate copy", { skip: process.platform !== "linux", timeout: 15000 }, async t => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "installation-source-cut-")));
    const source = path.join(top, "source"), copy = path.join(top, "copy");
    for (const dir of [path.join(top, "home"), ...ids.map(id => workspace(source, id))]) mkdir(dir);
    const settings = writer(t, "settings", top, source), projects = writer(t, "projects", top, source);
    // Writer hooks run before this cleanup.
    t.after(() => fs.rmSync(top, { recursive: true, force: true }));
    const drained = new Set();
    const createCopy = inventory => {
        assert.ok([settings, projects].every(proc => drained.has(proc) && proc.exitedCleanly()), "both admitted writers must drain and exit");
        assert.deepEqual([...inventory].sort(), [...ids].sort(), "incomplete synthetic storage set");
        assert.deepEqual(Object.keys(readJson(registry(source)).projects).sort(), [...ids].sort());
        for (const id of ids) {
            const root = workspace(source, id);
            assert.equal(readJson(registry(source)).projects[id].rootPath, root);
            assert.equal(fs.realpathSync(root), root);
        }
        fs.cpSync(source, copy, { recursive: true, force: false, errorOnExist: true });
    };
    assert.deepEqual(await settings.command("seed"), { state: "seeded" });
    assert.equal(readJson(overrides(source)).MAX_ITERATIONS, 12);
    assert.equal(readJson(floor(source, beta)).settings.KEEP_RECENT_EXCHANGES, 4);
    for (const proc of [settings, projects]) assert.deepEqual(await proc.command("admit"), { state: "admitted" });
    assert.throws(() => createCopy(ids), /both admitted writers must drain and exit/);
    assert.deepEqual(await settings.command("close"), { state: "drained", before: 12, split: [21, 12], mirrors: 1, after: 21 });
    drained.add(settings);
    const afterSettingsCut = bodyBytes(source);
    assert.deepEqual(await settings.command("late-settings-write"), { state: "refused" });
    assert.deepEqual(bodyBytes(source), afterSettingsCut);
    await settings.stop();
    assert.throws(() => createCopy(ids), /both admitted writers must drain and exit/);
    assert.deepEqual(await projects.command("close"), { state: "drained", workspaceValue: 8 });
    drained.add(projects);
    const cutBytes = bodyBytes(source);
    assert.deepEqual(await projects.command("late-registry-and-profile-write"), { state: "refused" });
    assert.deepEqual(bodyBytes(source), cutBytes);
    assert.throws(() => createCopy(ids), /both admitted writers must drain and exit/);
    await projects.stop();
    assert.throws(() => createCopy([alpha]), /incomplete synthetic storage set/);
    assert.equal(fs.existsSync(copy), false);
    const betaRoot = workspace(source, beta), omitted = path.join(top, "omitted-beta");
    fs.renameSync(betaRoot, omitted);
    assert.throws(() => createCopy(ids), { code: "ENOENT" });
    assert.equal(fs.existsSync(copy), false);
    fs.renameSync(omitted, betaRoot);
    createCopy(ids);
    assert.deepEqual(bodyBytes(copy), cutBytes);
    // Moving only our original scratch tree away makes any accidental
    // projection from the original paths fail instead of silently passing.
    fs.renameSync(source, path.join(top, "retired-source"));
    const project = () => {
        const result = spawnSync(process.execPath, [worker, "projection", top], { cwd: copy, env: {}, timeout: 4000 });
        assert.ifError(result.error);
        return result;
    };
    const copyRegistry = registry(copy);
    const records = readJson(copyRegistry);
    records.projects[beta].rootPath = workspace(source, alpha);
    fs.writeFileSync(copyRegistry, JSON.stringify(records));
    const refused = project();
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout.length, 0, "a stale copied binding must yield no archive");
    fs.writeFileSync(copyRegistry, cutBytes[1]);
    const result = project();
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(JSON.parse(result.stdout.toString()).payload.components.map(part => part.data), [
        { MAX_ITERATIONS: 21 },
        { sourceProjectId: alpha, profileVersion: "1", settings: { AGENT_VERBOSE: false, MAX_ITERATIONS: 21 } },
        { sourceProjectId: beta, profileVersion: "1", settings: { KEEP_RECENT_EXCHANGES: 8 } }
    ]);
    assert.doesNotMatch(result.stdout.toString(), /omitted-profile|rootPath|synthetic reviewed Beta|permissions/);
    assert.deepEqual(bodyBytes(copy), cutBytes);
});
