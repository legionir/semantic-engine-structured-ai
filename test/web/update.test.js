"use strict";

/*
|--------------------------------------------------------------------------
| Self-update (agent/update): every road, on a real git repository
|--------------------------------------------------------------------------
|
| A bare "GitHub" remote and an installation cloned from it, holding a tiny
| console (bin/agent.js answers /api/health) whose MODE file says whether
| it starts, crashes, or crashes only on the real data.
|
|   versions   the newest stable tag; a version bump alone needs no npm ci
|   check      behind / up to date / ahead / diverged / no release; a file
|              changed by hand blocks the update
|   apply      installed and tried in .update/stage, waits for the running
|              tasks, closes, switches, exits 75 (exit mode); the new boot
|              confirms and can go back
|   failures   a version that cannot start is never switched to; cancel and
|              a drain timeout change nothing; new tasks are refused while
|              waiting, queued messages are not
|   boot       exit mode: a version dying on start is rolled back on the
|              4th boot; a server killed before the switch is not
|   spawn      the supervisor switches and starts the new version, or rolls
|              back when it dies
|   routes     admin only; the gate refuses new work while waiting
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { execFileSync, spawn, spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const Swap = require(path.join(REPO, "agent", "update", "UpdateSwap"));
const UpdateGit = require(path.join(REPO, "agent", "update", "UpdateGit"));
const UpdateManager = require(path.join(REPO, "agent", "update", "UpdateManager"));
const UpdateRoutes = require(path.join(REPO, "web", "server", "routes", "update"));
const { publicView } = require(path.join(REPO, "web", "server", "console", "updater"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "update-test-"));
const PIDS = path.join(ROOT, "pids");
const results = [];
let counter = 0;

fs.mkdirSync(PIDS);


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


function git(cwd, ...args) {

    return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "advice.detachedHead=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}


const APP = `
const http = require("http");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const mode = fs.readFileSync(path.join(root, "MODE"), "utf8").trim();
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--serve") + 1]);
const trial = String(process.env.STRUCTURED_AI_DATA_HOME || "").includes("structured-ai-update-");
if (mode === "crash" || (mode === "crash-live" && !trial)) { console.error("Error: fake crash (" + mode + ")"); process.exit(1); }
http.createServer((request, response) => response.end("ok")).listen(port, "127.0.0.1", () => {
    if (process.env.FAKE_PID_DIR) fs.writeFileSync(path.join(process.env.FAKE_PID_DIR, String(process.pid)), mode);
    if (process.env.FAKE_CONFIRM && !trial) require(process.env.FAKE_CONFIRM).confirm(root);
});
`;


/* a remote with one commit, an installation cloned from it, and a clone to push from */
function fixture() {

    const base = path.join(ROOT, `case-${++counter}`);
    const remote = path.join(base, "remote.git");
    const dev = path.join(base, "dev");
    const install = path.join(base, "install");

    fs.mkdirSync(dev, { recursive: true });
    git(base, "init", "--quiet", "--bare", "-b", "main", remote);
    git(dev, "init", "--quiet", "-b", "main");
    fs.mkdirSync(path.join(dev, "bin"));
    fs.writeFileSync(path.join(dev, "bin", "agent.js"), APP);
    fs.writeFileSync(path.join(dev, "MODE"), "ok\n");
    fs.writeFileSync(path.join(dev, "package.json"), JSON.stringify({ name: "fake", version: "1.0.0", engines: { node: ">=18" } }, null, 2));
    fs.writeFileSync(path.join(dev, "package-lock.json"), JSON.stringify({ name: "fake", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "fake", version: "1.0.0" } } }, null, 2));
    fs.writeFileSync(path.join(dev, ".gitignore"), "node_modules/\n.update/\n");
    git(dev, "add", "-A");
    git(dev, "commit", "--quiet", "-m", "first");
    git(dev, "remote", "add", "origin", remote);
    git(dev, "push", "--quiet", "origin", "main");
    git(base, "clone", "--quiet", "-b", "main", remote, install);
    fs.mkdirSync(path.join(install, "node_modules", "marker"), { recursive: true });
    fs.writeFileSync(path.join(install, "node_modules", "marker", "which"), "old");

    const push = (message, files) => {
        for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dev, file), text);
        git(dev, "add", "-A");
        git(dev, "commit", "--quiet", "-m", message);
        git(dev, "push", "--quiet", "--follow-tags", "origin", "main");
        return git(dev, "rev-parse", "HEAD");
    };

    return { base, remote, dev, install, push, head: () => git(install, "rev-parse", "HEAD") };
}


function manager(install, { settings = {}, hooks = {} } = {}) {

    const values = { UPDATE_RESTART: "exit", UPDATE_CHECK_HOURS: 0, UPDATE_DRAIN_TIMEOUT_S: 60, ...settings };
    const lines = [];
    const updater = new UpdateManager({
        install,
        container: false,
        settings: { get: key => values[key] },
        logs: () => ({ info: (_, line) => lines.push(line), warn: (_, line) => lines.push(line), error: (_, line) => lines.push(line) }),
        hooks
    });
    const handle = { argv: [], closed: 0, exitCode: null, close() { this.closed++; }, exit(code) { this.exitCode = code; } };

    updater.attach(handle);

    return { updater, handle, lines, values };
}


/* the consoles the supervisor started (they outlive it) */
function killStarted() {

    for (const pid of fs.readdirSync(PIDS)) {
        try {
            process.kill(Number(pid), "SIGKILL");
        } catch {
            /* already gone */
        }
        fs.rmSync(path.join(PIDS, pid), { force: true });
    }
}


async function availablePort() {

    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}


async function until(predicate, timeoutMs = 30000, what = "condition") {

    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }

    throw new Error(`timed out waiting for ${what}`);
}


/* the job ended: restarted (exit code) or stopped (no job) */
const finished = (updater, handle) => until(() => handle.exitCode !== null || !updater.job, 60000, "the update to end");


async function main() {

    await test("versions: the newest stable tag, Node ranges, GitHub repositories", async () => {

        const listing = ["v1.2.0", "v1.10.0", "v1.9.9", "v2.0.0-beta.1", "release-3", "1.11.0"]
            .map(tag => `abc\trefs/tags/${tag}`).join("\n");

        assert.strictEqual(UpdateGit.latestTag(listing), "1.11.0");
        assert.strictEqual(UpdateGit.latestTag("abc\trefs/heads/main"), null);
        assert.strictEqual(UpdateGit.nodeSatisfies(">=20", "20.0.0"), true);
        assert.strictEqual(UpdateGit.nodeSatisfies(">=20.11", "20.10.9"), false);
        assert.strictEqual(UpdateGit.nodeSatisfies(">=18", "22.1.0"), true);
        assert.strictEqual(UpdateGit.nodeSatisfies("^20 || ^22", "18.0.0"), true, "a range it cannot read does not block");
        assert.strictEqual(UpdateGit.githubRepo("git@github.com:legionir/semantic-engine-structured-ai.git"), "legionir/semantic-engine-structured-ai");
        assert.strictEqual(UpdateGit.githubRepo("https://github.com/a/b"), "a/b");
    });

    await test("versions: a version bump alone needs no npm ci; a dependency does", async () => {

        const repo = fixture();
        const first = repo.head();
        const bumped = repo.push("bump", {
            "package.json": JSON.stringify({ name: "fake", version: "1.1.0", engines: { node: ">=18" } }),
            "package-lock.json": JSON.stringify({ name: "fake", version: "1.1.0", lockfileVersion: 3, packages: { "": { name: "fake", version: "1.1.0" } } })
        });
        const added = repo.push("dependency", {
            "package-lock.json": JSON.stringify({ name: "fake", version: "1.1.0", lockfileVersion: 3, packages: { "": { name: "fake", version: "1.1.0", dependencies: { x: "1.0.0" } }, "node_modules/x": { version: "1.0.0" } } })
        });

        git(repo.install, "fetch", "--quiet", "origin");
        assert.strictEqual(await UpdateGit.dependenciesChanged(repo.install, first, bumped), false);
        assert.strictEqual(await UpdateGit.dependenciesChanged(repo.install, bumped, added), true);
    });

    await test("check: behind with its changes, then up to date; a file changed by hand blocks", async () => {

        const repo = fixture();
        const { updater } = manager(repo.install);

        let view = await updater.check();
        assert.strictEqual(view.relation, "same");
        assert.strictEqual(view.available, false);

        const second = repo.push("second change", { "notes.txt": "2" });
        repo.push("third change", { "notes.txt": "3" });

        view = await updater.check();
        assert.strictEqual(view.relation, "behind");
        assert.strictEqual(view.available, true);
        assert.strictEqual(view.latest.total, 2);
        assert.deepStrictEqual(view.latest.commits.map(item => item.subject), ["third change", "second change"]);
        assert.strictEqual(view.latest.dependencies_changed, false);
        assert.deepStrictEqual(view.blockers, []);
        assert.ok(second);

        fs.appendFileSync(path.join(repo.install, "MODE"), "edited\n");
        view = await updater.check();
        assert.deepStrictEqual(view.blockers.map(item => item.code), ["modified"]);
        assert.match(view.blockers[0].message, /MODE/);

        /* untracked files (a .env, a log) are not "changed by hand" */
        git(repo.install, "checkout", "--", "MODE");
        fs.writeFileSync(path.join(repo.install, ".env"), "X=1");
        view = await updater.check();
        assert.deepStrictEqual(view.blockers, []);
    });

    await test("check: ahead, diverged, an unreachable remote, a release channel with no release", async () => {

        const repo = fixture();
        const { updater, values } = manager(repo.install);

        git(repo.install, "commit", "--quiet", "--allow-empty", "-m", "local only");
        let view = await updater.check();
        assert.strictEqual(view.relation, "ahead");
        assert.strictEqual(view.available, false);

        repo.push("remote change", { "notes.txt": "r" });
        view = await updater.check();
        assert.strictEqual(view.relation, "diverged");
        assert.deepStrictEqual(view.blockers.map(item => item.code), ["diverged"]);

        values.UPDATE_CHANNEL = "release";
        view = await updater.check();
        assert.strictEqual(view.relation, "none");
        assert.strictEqual(view.available, false);
        assert.strictEqual(view.check_error, null);

        values.UPDATE_REMOTE = "nowhere";
        view = await updater.check();
        assert.match(view.check_error, /git remote failed|No such remote/i);
        assert.strictEqual(view.available, false);
    });

    await test("check: the release channel follows the newest stable tag", async () => {

        const repo = fixture();
        const { updater } = manager(repo.install, { settings: { UPDATE_CHANNEL: "release" } });

        repo.push("1.1.0", { "notes.txt": "1.1" });
        git(repo.dev, "tag", "v1.1.0");
        const tagged = git(repo.dev, "rev-parse", "HEAD");
        repo.push("after the release", { "notes.txt": "next" });
        git(repo.dev, "tag", "v1.2.0-rc.1");
        git(repo.dev, "push", "--quiet", "--tags", "origin");

        const view = await updater.check();
        assert.strictEqual(view.latest.ref, "v1.1.0");
        assert.strictEqual(view.latest.commit, tagged);
        assert.strictEqual(view.latest.total, 1);
    });

    await test("only an explicitly approved, verified revision may stage an update", async () => {
        const repo = fixture();
        const from = repo.head();
        const { updater, handle } = manager(repo.install);
        const approved = repo.push("approved candidate", { "notes.txt": "approved" });
        await updater.check();
        assert.throws(() => updater.begin("update"), /full approved commit/);
        assert.throws(() => updater.begin("update", { expectedCommit: approved.slice(0, 7) }), /full approved commit/);
        repo.push("new candidate", { "notes.txt": "new" });
        updater.begin("update", { expectedCommit: approved });
        await finished(updater, handle);
        const result = updater.view().last;
        assert.match(result.error, /confirm the new commit/);
        assert.equal(result.selected_commit, approved);
        assert.equal(result.applied_commit, null);
        assert.equal(repo.head(), from);
        assert.equal(handle.closed, 0);
        assert.equal(fs.existsSync(path.join(repo.install, ".update", "stage")), false);
    });

    await test("supervisor confirmation belongs to the same job and requires explicit done", () => {
        const { confirmationStatus } = require(path.join(REPO, "agent", "update", "UpdateConfirmation"));
        assert.equal(confirmationStatus(null, "one").status, "failed");
        assert.equal(confirmationStatus({ id: "two", status: "done" }, "one").status, "superseded");
        assert.equal(confirmationStatus({ id: "one", status: "failed" }, "one").status, "failed");
        assert.equal(confirmationStatus({ id: "one", status: "restarting" }, "one").status, "waiting");
        assert.equal(confirmationStatus({ id: "one", status: "done" }, "one").status, "done");
    });

    await test("apply (exit mode): tried first, waits for the running task, switches, exits 75; the new boot confirms and can go back", async () => {

        const repo = fixture();
        const from = repo.head();
        let running = 1;
        const calls = [];
        const { updater, handle } = manager(repo.install, {
            hooks: { work: () => ({ running, queued: 0 }), hold: () => calls.push("hold"), pause: () => calls.push("pause"), resume: () => calls.push("resume") }
        });
        const to = repo.push("new version", { "notes.txt": "new" });

        await updater.check();
        updater.begin("update", { expectedCommit: updater.view().latest.commit });
        assert.throws(() => updater.begin("update", { expectedCommit: to }), /already in progress/);

        await until(() => updater.job?.phase === "waiting", 30000, "the waiting phase");
        assert.strictEqual(fs.existsSync(path.join(repo.install, ".update", "stage", "bin", "agent.js")), true, "the stage holds the new version");
        assert.strictEqual(repo.head(), from, "nothing switched while tasks run");
        assert.strictEqual(updater.refuses({}), true, "a new task is refused");
        assert.strictEqual(updater.refuses({ fromQueue: true }), false, "a queued message still runs");

        running = 0;
        await finished(updater, handle);

        assert.strictEqual(handle.exitCode, Swap.RESTART_EXIT_CODE);
        assert.strictEqual(handle.closed, 1);
        assert.deepStrictEqual(calls, ["hold", "pause"]);
        assert.strictEqual(repo.head(), to);
        assert.strictEqual(git(repo.install, "symbolic-ref", "--short", "HEAD"), "main", "the branch moved, not a detached HEAD");
        assert.strictEqual(fs.readFileSync(path.join(repo.install, "node_modules", "marker", "which"), "utf8"), "old", "unchanged dependencies stay");

        const state = Swap.readState(repo.install);
        assert.strictEqual(state.status, "restarting");
        assert.deepStrictEqual(state.plan.from, { commit: from, branch: "main" });

        /* the new server */
        assert.ok(Swap.bootGuard(repo.install, { exit: () => assert.fail("no exit") }));
        assert.strictEqual(Swap.confirm(repo.install, "wrong-job"), null);
        assert.strictEqual(Swap.confirm(repo.install, state.id).status, "done");
        assert.strictEqual(Swap.readState(repo.install).selected_commit, to);
        assert.strictEqual(Swap.readState(repo.install).applied_commit, to);
        assert.strictEqual(fs.existsSync(path.join(repo.install, ".update", "stage")), false, "the stage is removed");

        const next = manager(repo.install);
        await next.updater.ready;
        const view = next.updater.view();
        assert.strictEqual(view.previous.commit, from);
        assert.strictEqual(view.last.status, "done");

        next.updater.begin("rollback");
        await finished(next.updater, next.handle);
        assert.strictEqual(next.handle.exitCode, Swap.RESTART_EXIT_CODE, next.updater.stopped?.error);
        assert.strictEqual(repo.head(), from);
    });

    await test("failures: a version that cannot start is never switched to", async () => {

        const repo = fixture();
        const from = repo.head();
        const calls = [];
        const { updater, handle } = manager(repo.install, { hooks: { resume: () => calls.push("resume") } });

        repo.push("broken", { MODE: "crash\n" });
        await updater.check();
        updater.begin("update", { expectedCommit: updater.view().latest.commit });
        await finished(updater, handle);

        assert.strictEqual(handle.exitCode, null);
        assert.strictEqual(handle.closed, 0);
        assert.strictEqual(repo.head(), from);
        assert.strictEqual(updater.view().last.status, "failed");
        assert.match(updater.view().last.error, /fake crash \(crash\)/);
        assert.deepStrictEqual(calls, ["resume"]);
        assert.strictEqual(fs.existsSync(path.join(repo.install, ".update", "stage")), false);
        assert.strictEqual(git(repo.install, "worktree", "list").split("\n").length, 1, "no worktree is left registered");
    });

    await test("failures: cancel while waiting, and a drain that times out, change nothing", async () => {

        const repo = fixture();
        const from = repo.head();
        const { updater, handle, values } = manager(repo.install, { hooks: { work: () => ({ running: 1, queued: 0 }) } });

        repo.push("new", { "notes.txt": "n" });
        await updater.check();
        updater.begin("update", { expectedCommit: updater.view().latest.commit });
        await until(() => updater.job?.phase === "waiting", 30000, "the waiting phase");
        assert.deepStrictEqual(updater.cancel(), { cancelled: true });
        await finished(updater, handle);
        assert.strictEqual(updater.view().last.status, "cancelled");
        assert.strictEqual(updater.refuses({}), false);
        assert.strictEqual(repo.head(), from);

        values.UPDATE_DRAIN_TIMEOUT_S = 1;
        updater.begin("update", { expectedCommit: updater.view().latest.commit });
        await finished(updater, handle);
        assert.match(updater.view().last.error, /still running/);
        assert.strictEqual(handle.exitCode, null);
        assert.strictEqual(repo.head(), from);
        assert.deepStrictEqual(updater.cancel(), { cancelled: false, error: "no update is in progress" });
    });

    await test("failures: stop_running stops the tasks and does not wait for a discussion", async () => {

        const repo = fixture();
        let running = 2;
        const stopped = [];
        const { updater, handle } = manager(repo.install, {
            hooks: { work: () => ({ running, queued: 0, discussions: 1 }), cancelAll: reason => { stopped.push(reason); running = 0; } }
        });

        updater.begin("restart", { stopRunning: true });
        await finished(updater, handle);
        assert.deepStrictEqual(stopped, ["the server is updating"]);
        assert.strictEqual(handle.exitCode, Swap.RESTART_EXIT_CODE);
        assert.strictEqual(Swap.readState(repo.install).plan, null, "a restart switches nothing");
    });

    await test("boot (exit mode): a version dying on start is rolled back on the 4th boot, with its dependencies", async () => {

        const repo = fixture();
        const from = repo.head();
        const to = repo.push("dies", { "notes.txt": "x" });

        git(repo.install, "fetch", "--quiet", "origin");
        fs.mkdirSync(path.join(repo.install, ".update", "stage", "node_modules", "marker"), { recursive: true });
        fs.writeFileSync(path.join(repo.install, ".update", "stage", "node_modules", "marker", "which"), "new");

        const plan = { from: { commit: from, branch: "main" }, to: { commit: to, branch: "main" }, modules: "swap" };
        Swap.writeState(repo.install, { id: "x", kind: "update", status: "restarting", mode: "exit", boots: 0, plan });
        Swap.apply(repo.install, plan);
        assert.strictEqual(fs.readFileSync(path.join(repo.install, "node_modules", "marker", "which"), "utf8"), "new");

        const exits = [];
        for (let boot = 1; boot <= 3; boot++) {
            assert.ok(Swap.bootGuard(repo.install, { exit: code => exits.push(code), log: () => {} }));
        }
        assert.deepStrictEqual(exits, []);

        assert.strictEqual(Swap.bootGuard(repo.install, { exit: code => exits.push(code), log: () => {} }), null);
        assert.deepStrictEqual(exits, [Swap.RESTART_EXIT_CODE]);
        assert.strictEqual(repo.head(), from);
        assert.strictEqual(fs.readFileSync(path.join(repo.install, "node_modules", "marker", "which"), "utf8"), "old");
        assert.strictEqual(Swap.readState(repo.install).status, "rolled_back");

        /* the old version boots normally and logs what happened once */
        assert.strictEqual(Swap.bootGuard(repo.install), null);
        const { updater, lines } = manager(repo.install);
        assert.strictEqual(updater.view().last.status, "rolled_back");
        assert.ok(lines.some(line => /rolled_back/.test(line)));
        assert.strictEqual(Swap.readState(repo.install).seen, true);
    });

    await test("boot: a server killed before the switch is not rolled back", async () => {

        const repo = fixture();
        const from = repo.head();
        const to = repo.push("never switched", { "notes.txt": "y" });

        git(repo.install, "fetch", "--quiet", "origin");
        Swap.writeState(repo.install, { id: "y", kind: "update", status: "restarting", mode: "exit", boots: 0, plan: { from: { commit: from, branch: "main" }, to: { commit: to, branch: "main" }, modules: "keep" } });

        assert.strictEqual(Swap.bootGuard(repo.install, { exit: () => assert.fail("no exit") }), null);
        assert.strictEqual(repo.head(), from);
        assert.strictEqual(Swap.readState(repo.install).status, "failed");
    });

    await test("spawn handoff waits for supervisor readiness before closing the old server", async () => {
        const repo = fixture();
        const port = await availablePort();
        const log = path.join(repo.install, ".update", "supervisor.log");
        const startOld = spawn(process.execPath, ["-e", `
            const path = require("path");
            const fs = require("fs");
            const install = process.argv[1];
            const port = process.argv[2];
            const Manager = require(process.argv[3]);
            const updater = new Manager({ install, container: false, settings: { get: name => name === "UPDATE_RESTART" ? "spawn" : 0 } });
            updater.attach({
                cwd: install,
                argv: [path.join(install, "bin", "agent.js"), "--serve", port],
                close() {
                    const log = path.join(install, ".update", "supervisor.log");
                    if (!fs.existsSync(log)) throw new Error("supervisor not ready");
                    fs.writeFileSync(path.join(install, ".update", "close.marker"), "ready");
                },
                exit: process.exit
            });
            updater.begin("restart");
        `, repo.install, String(port), path.join(REPO, "agent", "update", "UpdateManager")], {
            env: { ...process.env, FAKE_PID_DIR: PIDS, FAKE_CONFIRM: path.join(REPO, "agent", "update", "UpdateSwap.js") },
            stdio: "ignore"
        });
        try {
            const code = await new Promise(resolve => startOld.on("exit", resolve));
            assert.equal(code, 0);
            assert.equal(fs.readFileSync(path.join(repo.install, ".update", "close.marker"), "utf8"), "ready");
            await until(() => fs.existsSync(log) && /the server is up/.test(fs.readFileSync(log, "utf8")), 10000, "supervisor confirmation");
            assert.equal(Swap.readState(repo.install).status, "done");
        } finally {
            killStarted();
        }
    });

    await test("spawn mode: the supervisor switches and starts the new version; one that dies is rolled back", async () => {

        for (const mode of ["ok", "crash-live"]) {

            killStarted();
            const repo = fixture();
            const from = repo.head();
            const to = repo.push(`mode ${mode}`, { MODE: `${mode}\n`, "notes.txt": mode });
            const port = await availablePort();
            const gone = spawnSync(process.execPath, ["-e", ""]).pid;
            const plan = { from: { commit: from, branch: "main" }, to: { commit: to, branch: "main" }, modules: "keep" };
            const jobFile = path.join(repo.base, "job.json");

            git(repo.install, "fetch", "--quiet", "origin");
            Swap.writeState(repo.install, { id: `s-${mode}`, kind: "update", status: "restarting", mode: "spawn", boots: 0, plan });
            fs.writeFileSync(jobFile, JSON.stringify({
                install: repo.install, id: `s-${mode}`, pid: gone, plan, node: process.execPath,
                args: [path.join(repo.install, "bin", "agent.js"), "--serve", String(port)], cwd: repo.install,
                log: path.join(repo.base, "supervisor.log"), server_log: path.join(repo.base, "server.log")
            }));

            const supervisor = spawn(process.execPath, [path.join(REPO, "agent", "update", "restart-supervisor.js"), jobFile], {
                env: { ...process.env, FAKE_PID_DIR: PIDS, FAKE_CONFIRM: path.join(REPO, "agent", "update", "UpdateSwap.js") },
                stdio: "ignore"
            });

            await new Promise(resolve => supervisor.on("exit", resolve));
            const log = fs.readFileSync(path.join(repo.base, "supervisor.log"), "utf8");

            if (mode === "ok") {
                assert.match(log, /the server is up/);
                assert.strictEqual(repo.head(), to);
                assert.strictEqual(Swap.readState(repo.install).status, "done");
            } else {
                assert.match(log, /rolled back/);
                assert.strictEqual(repo.head(), from);
                const state = Swap.readState(repo.install);
                assert.strictEqual(state.status, "rolled_back");
                assert.match(state.error, /exited \(code 1\).*fake crash \(crash-live\)/);
                /* the supervisor exits right after spawning the old version;
                   a loaded runner can take a while to bring it up — wait the
                   standard 30s window like the other conditions in this file */
                await until(() => fs.readdirSync(PIDS).some(pid => fs.readFileSync(path.join(PIDS, pid), "utf8") === "ok"), 30000, "the old version to be started again");
            }
        }
    });

    await test("routes: admin only; the gate refuses new work while an update waits", async () => {

        const sent = [];
        const response = { statusCode: 0, setHeader() {}, end(body) { sent.push({ status: this.statusCode, body: JSON.parse(body) }); }, writeHead(status) { this.statusCode = status; } };
        const refusing = { refuses: () => true, view: () => ({ ok: true }) };
        const request = (method, pathname, admin = true) => ({
            claims: { master: admin },
            pathname,
            req: { method, headers: {}, on() {} },
            res: response,
            requireAdmin: () => {
                if (admin) return false;
                response.writeHead(403);
                response.end(JSON.stringify({ error: "admin token required" }));
                return true;
            }
        });

        assert.strictEqual(await UpdateRoutes({ updater: refusing }, request("GET", "/api/update", false)), true);
        assert.strictEqual(sent.pop().status, 403);

        for (const pathname of ["/api/tasks", "/api/discussion", "/api/queue", "/api/projects/p1/chat", "/api/projects/p1/tasks", "/api/projects/p1/discussions"]) {
            assert.strictEqual(await UpdateRoutes.gate({ updater: refusing }, request("POST", pathname)), true, pathname);
            assert.strictEqual(sent.pop().body.code, "UPDATING");
        }

        for (const [method, pathname] of [["POST", "/api/cancel"], ["POST", "/api/projects/p1/correction"], ["GET", "/api/tasks"], ["POST", "/api/approvals/1"]]) {
            assert.strictEqual(await UpdateRoutes.gate({ updater: refusing }, request(method, pathname)), false, `${method} ${pathname}`);
        }

        assert.strictEqual(await UpdateRoutes.gate({ updater: { refuses: () => false } }, request("POST", "/api/tasks")), false);
        assert.ok(UpdateRoutes.STARTS_WORK.test("/api/projects/a-b/queue"));

        /* every browser sees whether there is an update, never the paths or blockers */
        const view = publicView({ available: true, install: "/opt/x", blockers: [{ message: "secret path" }], latest: { ref: "main", version: "1", short: "abc1234", commits: [] }, running: { version: "1", short: "def5678", commit: "d" }, job: null, last: null });
        assert.deepStrictEqual(Object.keys(view).sort(), ["available", "job", "last", "latest", "running"]);
        assert.doesNotMatch(JSON.stringify(view), /opt|secret/);
    });

    killStarted();

    try {
        fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
        /* Windows may hold a just-killed console's folder a moment longer */
        console.log(`  (left ${ROOT}: ${error.code})`);
    }

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
