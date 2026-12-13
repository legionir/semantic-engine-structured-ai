"use strict";

/*
|--------------------------------------------------------------------------
| One list of test files (plan T2) and an untouched checkout (plan T1)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const groups = require(path.join(REPO, "ci", "test-groups.js"));
const tracked = require(path.join(REPO, "ci", "tracked-files.js"));
const runner = require(path.join(REPO, "ci", "run-tests.js"));
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.stack}`);
    }
}

function testFilesOnDisk() {
    const found = [];
    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== "fixtures" && entry.name !== "node_modules") walk(full);
            } else if (entry.name.endsWith(".test.js")) {
                found.push(path.relative(REPO, full).split(path.sep).join("/"));
            }
        }
    };
    walk(path.join(REPO, "test"));
    return found.sort();
}

function run(file) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, [file], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { output += chunk; });
        child.on("close", code => resolve({ code, output }));
    });
}

(async () => {

    await test("every *.test.js is in exactly one group, and every listed file exists", () => {
        const listed = groups.GROUPS.flatMap(group => group.files);
        const seen = new Map();
        for (const file of listed) seen.set(file, (seen.get(file) || 0) + 1);
        assert.deepEqual([...seen].filter(([, count]) => count > 1).map(([file]) => file), [], "listed twice");
        assert.deepEqual(listed.filter(file => !fs.existsSync(path.join(REPO, file))), [], "listed but missing");
        assert.deepEqual(testFilesOnDisk().filter(file => !seen.has(file)), [], "in no group: add it to ci/test-groups.js");
    });

    await test("npm test is the union of the non-integration groups, and every test:* script is generated", () => {
        const union = groups.GROUPS.filter(group => !group.integration).flatMap(group => group.files);
        assert.deepEqual(groups.entries().map(entry => entry.file), union);
        const generated = groups.scripts();
        /* test:visual is a browser capture producing PNGs, not a run-tests TAP group (same category as coverage/benchmark). */
        const actual = Object.fromEntries(Object.entries(pkg.scripts).filter(([key]) => key === "test" || (key.startsWith("test:") && key !== "test:coverage" && key !== "test:p1:benchmark" && key !== "test:visual")));
        assert.deepEqual(actual, generated, "package.json test scripts drifted from ci/test-groups.js");
        assert.ok(groups.byName("p0").integration && groups.byName("sandbox").integration);
        assert.throws(() => groups.byName("nope"), /unknown test group/);
    });

    await test("the runner accepts complete Node TAP summaries across supported reporter formats", () => {
        const classic = ["TAP version 13", "1..3", "# tests 3", "# pass 3", "# fail 0"].join("\n");
        const pretty = ["ℹ tests 2", "ℹ pass 2", "ℹ fail 0"].join("\n");
        const failed = ["# tests 2", "# pass 1", "# fail 1"].join("\n");

        assert.deepEqual(runner.summaryOf(classic), {
            passed: 3,
            total: 3,
            line: "3/3 passed (TAP; 0 failed)"
        });
        assert.deepEqual(runner.summaryOf(pretty), {
            passed: 2,
            total: 2,
            line: "2/2 passed (TAP; 0 failed)"
        });
        assert.deepEqual(runner.summaryOf(failed), {
            passed: 1,
            total: 2,
            line: "1/2 passed (TAP; 1 failed)"
        });
        assert.strictEqual(runner.summaryOf("# tests 2\n# pass 2"), null);
    });

    await test("test children get fresh state and only allowed runner variables", () => {
        const scratch = path.join(os.tmpdir(), "isolated-fixture");
        const base = { PATH: "/toolchain", HOME: "/operator", NODE_OPTIONS: "--inspect", AGENT_API_KEY: "fixture", HTTP_PROXY: "fixture", TEST_TIME_SCALE: "4", NODE_V8_COVERAGE: "/coverage" };
        const env = runner.childEnvironment(base, process.platform, scratch);
        assert.equal(env.PATH, base.PATH);
        assert.equal(env.TEST_TIME_SCALE, "4");
        assert.equal(env.NODE_V8_COVERAGE, "/coverage");
        for (const name of ["NODE_OPTIONS", "AGENT_API_KEY", "HTTP_PROXY"]) assert.equal(env[name], undefined);
        assert.equal(env.HOME, path.join(scratch, "home"));
        assert.equal(env.TMPDIR, path.join(scratch, "tmp"));
        assert.equal(env.STRUCTURED_AI_DATA_HOME, path.join(scratch, "data"));
        assert.equal(env.STRUCTURED_AI_ROOT, path.join(scratch, "root"));
        assert.equal(env.AGENT_ENV_FILE, "none");
    });

    await test("the tracked-file check names a file a run changed", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracked-"));
        try {
            const git = (...args) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
            git("init", "-q");
            fs.writeFileSync(path.join(dir, "a.txt"), "a");
            fs.writeFileSync(path.join(dir, "b.txt"), "b");
            git("add", ".");
            git("commit", "-qm", "init");
            const before = tracked.snapshot(dir);
            assert.ok(before && before.size === 2);
            fs.writeFileSync(path.join(dir, "b.txt"), "bb");
            assert.deepEqual(tracked.changed(before, tracked.snapshot(dir)), ["b.txt"]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    await test("two live-edit test files in parallel both pass and leave the checkout untouched", async () => {
        const before = tracked.snapshot(REPO);
        const [first, second] = await Promise.all([
            run("test/prompt/builder.test.js"),
            run("test/contracts/prompt.contract.test.js")
        ]);
        assert.equal(first.code, 0, first.output.slice(-2000));
        assert.equal(second.code, 0, second.output.slice(-2000));
        assert.deepEqual(tracked.changed(before, tracked.snapshot(REPO)), []);
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
})();
