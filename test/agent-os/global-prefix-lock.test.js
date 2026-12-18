"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");

const checker = path.resolve(__dirname, "../../ci/agent-os-global-lock.js");
const seedBytes = Buffer.from("Synthetic cached fixture bytes; never installed.\n");
const seedVersion = "1.2.3";
const seedName = "fixture-dependency";
const seedFile = `${seedName}-${seedVersion}.tgz`;
const digest = createHash("sha512").update(seedBytes).digest();
const lockTemplate = {
    lockfileVersion: 3,
    packages: {
        "": { name: "structured-ai", version: "0.1.0", dependencies: { [seedName]: "^1.2.3" } },
        [`node_modules/${seedName}`]: { version: seedVersion, resolved: `https://registry.npmjs.org/${seedName}/-/${seedFile}`, integrity: `sha512-${digest.toString("base64")}` },
        "node_modules/fixture-dev": { version: "4.5.6", dev: true }
    }
};

function makeFixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-prefix-lock café-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const lock = structuredClone(lockTemplate);
    const file = path.join(root, "package-lock.json");
    fs.writeFileSync(file, JSON.stringify(lock));
    const cache = path.join(root, "cache"), output = path.join(root, "archives"), modules = path.join(root, "prefix", "lib", "node_modules");
    const hex = digest.toString("hex");
    const content = path.join(cache, "_cacache", "content-v2", "sha512", hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
    for (const folder of [path.dirname(content), output, modules]) fs.mkdirSync(folder, { recursive: true });
    const run = (mode, ...paths) => {
        const res = spawnSync(process.execPath, [checker, mode, file, ...paths], { cwd: root, encoding: "utf8", timeout: 10000 });
        assert.ifError(res.error);
        assert.equal(res.signal, null);
        return res;
    };
    function installed(name, metadata) {
        const directory = path.join(modules, name);
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, ...metadata }));
        return directory;
    }
    installed("structured-ai", { version: "0.1.0", dependencies: { [seedName]: "^1.2.3" } });
    return { run, lock, file, cache, output, content, modules, installed };
}

function errors(result, pattern) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
}

test("cached dependencies are copied by the lockfile digest, ignoring development packages", t => {
    const f = makeFixture(t);
    fs.writeFileSync(f.content, seedBytes);
    const result = f.run("seed", f.cache, f.output);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readdirSync(f.output), [seedFile]);
    assert.deepEqual(fs.readFileSync(path.join(f.output, seedFile)), seedBytes);
    assert.deepEqual(fs.readFileSync(f.content), seedBytes);
});

test("no archive is seeded for missing, altered or non-allowlisted sources", t => {
    const f = makeFixture(t);
    errors(f.run("seed", f.cache, f.output), /is missing; no dependency was fetched/);
    fs.writeFileSync(f.content, "wrong synthetic payload");
    errors(f.run("seed", f.cache, f.output), /Lockfile integrity mismatch/);
    f.lock.packages[`node_modules/${seedName}`].resolved = `https://fixture.invalid/${seedFile}`;
    fs.writeFileSync(f.file, JSON.stringify(f.lock));
    errors(f.run("seed", f.cache, f.output), /Expected values to be strictly equal/);
    assert.deepEqual(fs.readdirSync(f.output), []);
});

test("the installed prefix must contain exactly the locked package versions and flat dependency locations", t => {
    const f = makeFixture(t);
    const folder = f.installed(seedName, { version: seedVersion });
    const checked = f.run("installed", f.modules);
    assert.equal(checked.status, 0, checked.stderr);
    assert.deepEqual(JSON.parse(checked.stdout).lockedRuntimeDependencies, { [seedName]: seedVersion });
    f.installed(seedName, { version: "9.9.9" });
    errors(f.run("installed", f.modules), /Expected values to be strictly equal/);
    f.installed(seedName, { version: seedVersion });
    fs.mkdirSync(path.join(folder, "node_modules"));
    errors(f.run("installed", f.modules), /does not allow additional nested dependencies/);
});
