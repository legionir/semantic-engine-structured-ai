"use strict";

/*
|--------------------------------------------------------------------------
| Architecture checks (plan A1, A2)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const arch = require(path.join(REPO, "ci", "check-architecture.js"));
const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}

test("the repository passes: no core cycle, one facade, budgeted lazy requires, no unused export", () => {
    const result = arch.check();
    assert.deepEqual(result.problems, []);
    assert.ok(result.entries.length <= arch.maxEntryPoints());
    assert.deepEqual(result.entries, ["agent/index.js", "agent/mcp/McpRegistryInstall.js"]);
});

test("the facade is lazy: requiring it loads no runtime module", () => {
    const before = new Set(Object.keys(require.cache));
    const core = require(path.join(REPO, "agent"));
    const loaded = Object.keys(require.cache).filter(file => !before.has(file));
    assert.deepEqual(loaded.map(file => path.relative(REPO, file).split(path.sep).join("/")), ["agent/index.js"]);
    assert.equal(typeof core.config.get, "function");
});

test("the Core resource route accesses the sampler through the lazy facade", () => {
    const sampleModule = require.resolve(path.join(REPO, "agent/os/CoreResources"));
    assert.equal(require.cache[sampleModule], undefined);
    require(path.join(REPO, "web/server/routes/agent-os"));
    assert.equal(require.cache[sampleModule], undefined, "Loading the route does not load the sampler");
    const core = require(path.join(REPO, "agent"));
    assert.equal(typeof core.AgentOsCoreResources.sampleCoreResources, "function");
    assert.ok(require.cache[sampleModule]);
});

test("a load-time cycle in a core directory is found; a lazy require does not count", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-fixture-"));
    try {
        fs.writeFileSync(path.join(dir, "a.js"), "const b = require(\"./b\");\n");
        fs.writeFileSync(path.join(dir, "b.js"), "const a = require(\"./a\");\n");
        fs.writeFileSync(path.join(dir, "c.js"), "function f() {\n    return require(\"./d\");\n}\n");
        fs.writeFileSync(path.join(dir, "d.js"), "const c = require(\"./c\");\n");
        const files = ["a", "b", "c", "d"].map(name => path.join(dir, `${name}.js`));
        const { top, lazy } = arch.requireGraph(files);
        const cycles = arch.coreCycles(top, () => true);
        assert.equal(cycles.length, 1);
        assert.deepEqual(cycles[0].map(file => path.basename(file)), ["a.js", "b.js"]);
        assert.equal(lazy.length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("export names are read from both export forms", () => {
    const names = arch.exportNames("module.exports = {\n    alpha,\n    beta: other,\n    gamma() {},\n    ...spread\n};\nexports.delta = 1;\n");
    assert.deepEqual([...names].sort(), ["alpha", "beta", "delta", "gamma"]);
});

test("a legacy identifier is caught outside the migration layer, not in comments or strings", () => {
    const found = arch.legacyIdentifiers({});
    assert.ok(found.some(item => item.startsWith("agent/persistence/DataRoot.js:")), "the migration code itself is seen when not exempt");
    assert.ok(!found.some(item => item.startsWith("agent/discussion/persona-data/")), "a persona named legacy in a string is not code");
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
