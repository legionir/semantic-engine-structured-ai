"use strict";

/*
| Plan S2: no git process the agent starts on the host runs a program the
| repository configured. A poisoned repository (core.fsmonitor, hooks,
| diff.external) is driven through every module that runs git; none of
| the planted programs may run. A control run of plain git proves the
| poison works on this machine.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "safe-git-")));
const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), "safe-git-data-"));
process.env.WORKSPACE_ROOT = workspace;
process.env.STRUCTURED_AI_DATA_HOME = dataHome;
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";

const ROOT = path.resolve(__dirname, "..", "..");
const SafeGit = require("../../agent/tools/git/SafeGit");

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


const markers = path.join(workspace, "..", `${path.basename(workspace)}-markers`);
fs.mkdirSync(markers, { recursive: true });

const markScript = path.join(markers, "mark.js").split(path.sep).join("/");
fs.writeFileSync(markScript, `require("fs").writeFileSync(${JSON.stringify(markers)} + "/" + process.argv[2], "ran");\n`);

const node = process.execPath.split(path.sep).join("/");

function plainGit(args, cwd = workspace) {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function marks() {
    return fs.readdirSync(markers).filter(name => name !== "mark.js");
}

function clearMarks() {
    for (const name of marks()) fs.rmSync(path.join(markers, name), { force: true });
}

function poison() {

    plainGit(["init", "-q"]);
    plainGit(["config", "user.email", "t@example.com"]);
    plainGit(["config", "user.name", "t"]);
    fs.writeFileSync(path.join(workspace, "a.txt"), "one\n");
    fs.writeFileSync(path.join(workspace, ".gitattributes"), "*.txt filter=evil diff=evil\n");
    plainGit(["add", "a.txt", ".gitattributes"]);
    plainGit(["-c", "core.hooksPath=", "commit", "-q", "-m", "init"]);
    fs.writeFileSync(path.join(workspace, "a.txt"), "two\n");

    plainGit(["config", "core.fsmonitor", `"${node}" "${markScript}" fsmonitor`]);
    plainGit(["config", "diff.external", `"${node}" "${markScript}" diffext`]);
    plainGit(["config", "filter.evil.process", `"${node}" "${markScript}" filterprocess`]);
    plainGit(["config", "filter.evil.clean", `"${node}" "${markScript}" filterclean`]);
    plainGit(["config", "diff.evil.textconv", `"${node}" "${markScript}" textconv`]);
    plainGit(["config", "core.sshCommand", `"${node}" "${markScript}" ssh`]);

    const hooks = path.join(workspace, ".git", "hooks");
    for (const hook of ["pre-commit", "post-commit", "commit-msg", "post-checkout"]) {
        fs.writeFileSync(path.join(hooks, hook), `#!${node}\nprocess.argv[2] = ${JSON.stringify(hook)};\nrequire(${JSON.stringify(markScript)});\n`);
        fs.chmodSync(path.join(hooks, hook), 0o755);
    }
}


async function main() {

    await test("hardened argv carries the overrides, and diff/log/show skip external drivers", () => {
        const args = SafeGit.hardenedArgs(["diff", "--stat"]);
        assert.ok(args.includes("core.fsmonitor=false"));
        assert.ok(args.includes("protocol.ext.allow=never"));
        assert.ok(args.some(item => item.startsWith("core.hooksPath=")));
        const at = args.indexOf("diff");
        assert.deepEqual(args.slice(at, at + 3), ["diff", "--no-ext-diff", "--no-textconv"]);
        assert.ok(!SafeGit.hardenedArgs(["status"]).includes("--no-ext-diff"));
        assert.ok(!SafeGit.hardenedArgs(["commit"], { repoHooks: true }).some(item => item.startsWith("core.hooksPath=")));
    });

    await test("no module spawns git directly; all of them go through SafeGit", () => {
        const offenders = [];
        const pattern = /(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*("git"|'git'|[^,()]*\|\|\s*"git")/;
        const walk = dir => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name !== "node_modules" && entry.name !== "vendor") walk(full);
                } else if (entry.name.endsWith(".js") && !full.endsWith(path.join("git", "SafeGit.js"))) {
                    if (pattern.test(fs.readFileSync(full, "utf8"))) offenders.push(path.relative(ROOT, full));
                }
            }
        };
        walk(path.join(ROOT, "agent"));
        walk(path.join(ROOT, "web", "server"));
        walk(path.join(ROOT, "bin"));
        /* the doctor only runs `git --version` outside any repository; the
           update swap runs from a copy without SafeGit and hardens itself */
        const exempt = [path.join("cli", "ServerDoctor.js"), path.join("update", "UpdateSwap.js")];
        assert.deepEqual(offenders.filter(file => !exempt.some(name => file.endsWith(name))), []);
    });

    if (process.platform === "win32") {
        console.log("  skip planted repository programs (POSIX hook scripts)");
        finish();
    }

    poison();

    await test("control: plain git runs the planted fsmonitor and filter (the poison works here)", () => {
        clearMarks();
        try { plainGit(["status", "--porcelain"]); } catch { /* the planted programs speak no protocol */ }
        try { plainGit(["diff", "--stat"]); } catch { /* the planted filter fails the diff */ }
        assert.ok(marks().includes("fsmonitor"), `markers: ${marks().join(",")}`);
        assert.ok(marks().some(name => name.startsWith("filter")), `markers: ${marks().join(",")}`);
        clearMarks();
    });

    await test("local programs are overridden, standard LFS filters and global helpers kept", () => {
        const args = SafeGit._internal.localOverrides(workspace);
        for (const key of ["filter.evil.process=", "filter.evil.clean=", "diff.evil.textconv=", "diff.external=", "core.sshcommand="]) {
            assert.ok(args.map(item => item.toLowerCase()).includes(key), `missing ${key} in ${args.join(" ")}`);
        }
        plainGit(["config", "filter.lfs.process", "git-lfs filter-process"]);
        assert.ok(!SafeGit._internal.localOverrides(workspace).some(item => item.startsWith("filter.lfs")));
        plainGit(["config", "--unset", "filter.lfs.process"]);
        plainGit(["config", "filter.git-crypt.clean", '"git-crypt" clean']);
        assert.ok(!SafeGit._internal.localOverrides(workspace).some(item => item.startsWith("filter.git-crypt")));
        plainGit(["config", "filter.git-crypt.clean", '"git-crypt" clean; rm -rf x']);
        assert.ok(SafeGit._internal.localOverrides(workspace).some(item => item.startsWith("filter.git-crypt")));
        plainGit(["config", "--remove-section", "filter.git-crypt"]);
    });

    const tools = require("../../agent/tools");
    const run = (name, args) => tools.executeTool(name, args, { agent: "safe-git-test" });

    await test("git tools (status, diff, log, add, commit) run no planted program", async () => {
        clearMarks();
        await run("git_status", {});
        await run("git_diff", {});
        await run("git_log", { limit: 2 });
        await run("git_add", { paths: ["a.txt"] });
        await run("git_commit", { message: "change" });
        assert.equal(plainGit(["log", "--format=%s", "-1"]).trim(), "change");
        assert.deepEqual(marks(), []);
        fs.writeFileSync(path.join(workspace, "a.txt"), "three\n");
    });

    await test("telemetry, repository detection, review and snapshots run no planted program", async () => {
        clearMarks();
        await require("../../agent/runtime/Telemetry")._gitStatusMap(workspace);
        const { RepositoryDetector } = require("../../agent/runtime/RepositoryDetector");
        const detected = await new RepositoryDetector({ timeoutMs: 10000 }).refresh(workspace);
        assert.equal(detected.type, "git");
        const diff = await require("../../agent/review/ReviewRunner").collectDiff(workspace, { target: "diff" });
        assert.ok(JSON.stringify(diff).includes("three"));
        await require("../../agent/runtime/RunSnapshots").capture(workspace, "safegit1", "before").catch(() => null);
        assert.deepEqual(marks(), []);
    });

    await test("git runs beside the event loop, never blocking it (nightly slow git)", async () => {
        if (process.platform === "win32") return;
        /* a git that takes 250 ms per call: a blocking call freezes every
           timer for that long, an asynchronous one lets them tick */
        const slow = fs.mkdtempSync(path.join(os.tmpdir(), "safe-git-slow-"));
        const real = (process.env.PATH || "").split(path.delimiter)
            .map(dir => path.join(dir, "git"))
            .find(file => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } });
        fs.writeFileSync(path.join(slow, "git"), `#!/bin/sh\nsleep 0.25\nexec "${real}" "$@"\n`, { mode: 0o755 });
        const pathBefore = process.env.PATH;
        process.env.PATH = `${slow}${path.delimiter}${pathBefore}`;
        let last = Date.now();
        let longest = 0;
        const timer = setInterval(() => {
            longest = Math.max(longest, Date.now() - last);
            last = Date.now();
        }, 5);
        try {
            const started = Date.now();
            await require("../../agent/runtime/Telemetry")._gitStatusMap(workspace);
            await SafeGit.runGit(["rev-parse", "--show-toplevel"], { cwd: workspace });
            const elapsed = Date.now() - started;
            assert.ok(elapsed >= 750, `the slow git was not used (${elapsed} ms)`);
            assert.ok(longest < 200, `the event loop stood still for ${longest} ms during git`);
        } finally {
            clearInterval(timer);
            process.env.PATH = pathBefore;
            fs.rmSync(slow, { recursive: true, force: true });
        }
    });

    await test("GIT_RUN_REPO_HOOKS lets the repository hooks run on commit", async () => {
        clearMarks();
        const settings = require("../../agent/config");
        settings.set("GIT_RUN_REPO_HOOKS", true);
        try {
            await run("git_add", { paths: ["a.txt"] });
            await run("git_commit", { message: "with hooks" });
        } finally {
            settings.reset("GIT_RUN_REPO_HOOKS");
        }
        assert.ok(marks().includes("pre-commit"), `markers: ${marks().join(",")}`);
        assert.ok(!marks().includes("fsmonitor"));
    });

    tools.shutdown?.();
    finish();
}


function cleanup() {
    for (const dir of [workspace, markers, dataHome]) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

function finish() {
    cleanup();
    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    cleanup();
    process.exit(1);
});
