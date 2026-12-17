"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { test } = require("node:test");
const { RunScheduler } = require("../../agent/runtime/RunScheduler");
const RunLock = require("../../agent/persistence/RunLock");

test("a forcibly exited CLI-side lock holder does not stop a neighbouring project", { timeout: 5000 }, async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "project-process-recovery-"));
    const failedRoot = path.join(fixture, "child-data");
    const neighbourRoot = path.join(fixture, "neighbour-data");
    const lockModule = require.resolve("../../agent/persistence/RunLock");
    const child = spawn(process.execPath, ["-e", `
        require(process.argv[1]).acquire(process.argv[2], { owner: "fixture-cli" });
        process.send("locked");
        setInterval(() => {}, 100);
    `, lockModule, failedRoot], { cwd: fixture, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const exited = once(child, "exit");
    const ready = once(child, "message");
    const scheduler = new RunScheduler();
    let releaseNeighbour;
    let signalNeighbour;
    const gate = new Promise(resolve => { releaseNeighbour = resolve; });
    const started = new Promise(resolve => { signalNeighbour = resolve; });
    const running = scheduler.schedule("neighbour", async () => {
        const unlock = RunLock.acquire(neighbourRoot);
        signalNeighbour();
        try {
            await gate;
            return "neighbour finished";
        } finally {
            unlock();
        }
    });
    try {
        const message = await Promise.race([ready.then(([value]) => value), exited.then(() => "exited early")]);
        assert.equal(message, "locked");
        await started;
        assert.equal(RunLock.read(failedRoot).pid, child.pid);
        assert.equal(RunLock.read(neighbourRoot).pid, process.pid);
        assert.ok(child.kill("SIGKILL"));
        const [code, signal] = await exited;
        assert.equal(code, null);
        assert.equal(signal, "SIGKILL");
        assert.throws(() => RunLock.acquire(failedRoot), { code: "RUN_LOCKED", pid: child.pid });
        assert.equal(RunLock.read(neighbourRoot).pid, process.pid);
        releaseNeighbour();
        assert.equal(await running, "neighbour finished");
        assert.equal(RunLock.read(neighbourRoot), null);
    } finally {
        releaseNeighbour();
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await Promise.allSettled([exited, running]);
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});
