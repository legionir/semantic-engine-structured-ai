"use strict";

/* P1-6: user-provided regex evaluation must not block the main event loop. */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "p1-regex-worker-"));
process.env.WORKSPACE_ROOT = workspace;
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";

const tools = require("../../agent/tools");
const { RepositoryDetector } = require("../../agent/runtime/RepositoryDetector");
const run = (name, args) => tools.executeTool(name, args, { agent: "p1-regex-worker-test" });


async function main() {

    let heartbeat = 0;
    const tick = setInterval(() => heartbeat++, 20);

    try {
        const detector = new RepositoryDetector({
            execFileImpl: (_command, args, _options, callback) => {
                setTimeout(() => {
                    const value = args[0] === "rev-parse" && args[1] === "--show-toplevel" ? workspace
                        : args[0] === "status" ? ""
                            : args[1] === "--abbrev-ref" ? "main"
                                : "abc123";
                    callback(null, `${value}\n`);
                }, 15);
            }
        });
        const detectStarted = Date.now();
        const initialRepository = detector.detect(workspace);
        assert.ok(Date.now() - detectStarted < 10, "repository detection blocked the caller");
        assert.equal(initialRepository.available, false, "uncached repository state should not block prompt construction");
        const refreshedRepository = await detector.refresh(workspace);
        assert.equal(refreshedRepository.type, "git");
        assert.equal(refreshedRepository.branch, "main");
        assert.equal(refreshedRepository.clean, true);
        console.log("  ok   git status and repository metadata refresh asynchronously into a cache");

        const { MAX_READ_BYTES } = require("../../agent/tools/filesystem/BoundedRead");
        const RegexWorkerMatcher = require("../../agent/tools/search/RegexWorker");
        const needle = "sample match";
        await fs.promises.writeFile(path.join(workspace, "small.txt"), `${needle}\n`);
        await fs.promises.writeFile(path.join(workspace, "over-limit.txt"), `${needle}${"x".repeat(MAX_READ_BYTES)}`);
        const started = await run("search_start", {
            path: ".", query: "^sample match", is_regex: true, wait_ms: 100, max_results: 10
        });
        let current = started;
        const deadline = Date.now() + 4500;
        while (current.status === "running" && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 50));
            current = await run("search_get", { search_id: started.search_id });
        }
        assert.equal(current.status, "completed", `search status was ${current.status}`);
        assert.deepStrictEqual(current.results.map(result => result.path), ["small.txt"]);
        console.log("  ok   regex search reads a normal file and skips an oversized one");

        // Model a worker that never replies without evaluating an expensive regex.
        const matcher = new RegexWorkerMatcher("^sample", "", 250);
        matcher.worker.postMessage = () => {};
        const exited = new Promise(resolve => matcher.worker.once("exit", resolve));
        const before = heartbeat;
        try {
            await assert.rejects(matcher.test(needle), /exceeded 250 ms/);
            await exited;
            assert.ok(heartbeat - before >= 2, "the main event loop remains responsive");
            await assert.rejects(matcher.test(needle), /worker is closed/);
        } finally {
            await matcher.close();
        }
        console.log("  ok   a stalled regex worker is terminated without blocking the event loop");
        console.log("\n3/3 passed");
    } finally {
        clearInterval(tick);
        tools.shutdown();
        fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

main().catch(error => {
    console.error(error);
    tools.shutdown();
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    process.exit(1);
});
