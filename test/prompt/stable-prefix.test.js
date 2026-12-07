"use strict";

/*
| Plan P2: in a multi-turn run every message of request n except the last
| (run_status) reappears byte for byte at the start of request n+1, so a
| provider's prompt cache covers the whole history, not only the tools.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "p2-prefix-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = process.env.STRUCTURED_AI_DATA_HOME || fs.mkdtempSync(path.join(os.tmpdir(), "p2-prefix-home-"));
process.env.MAX_RUN_MS = "20000";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";

for (const name of ["a.txt", "b.txt", "c.txt"]) fs.writeFileSync(path.join(WORKSPACE, name), `${name}\n`);

const REPO = path.resolve(__dirname, "..", "..");
let failed = 0;

function tool(id, name, args) {
    return JSON.stringify({ version: "1.0", action: "tool_call", tool_calls: [{ id, name, arguments: args, depends_on: [] }], delegations: null, response: null, data: null, error: null, performed: null });
}

const call = (id, file) => tool(id, "fs_read", { path: file });


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const requests = [];
    /* the plan changes mid-run too: live state must not touch the prefix */
    const answers = [
        tool("p1", "plan_set", { objective: "read three files", phases: [{ id: "P1", title: "read", steps: [{ id: "P1.1", title: "read them" }] }] }),
        call("r1", "a.txt"),
        call("r2", "b.txt"),
        call("r3", "c.txt"),
        tool("u1", "plan_update", { updates: [{ id: "P1.1", status: "done", evidence: "read a, b and c" }] }),
        JSON.stringify({ action: "final", response: "read all three" })
    ];

    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            requests.push(JSON.parse(body));
            /* a little time passes between turns, as it does for a real model */
            setTimeout(() => {
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answers[requests.length - 1] }, finish_reason: "stop" }] }));
            }, 30);
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    runtime.settings.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    runtime.settings.set("ENDPOINT_MAIN_MODEL", "stub-model");

    try {
        await runtime.runAgent({ task: "read a.txt, b.txt and c.txt" });

        assert.equal(requests.length, 6, "five tool turns and the answer");

        for (let n = 0; n + 1 < requests.length; n++) {
            const current = requests[n].messages;
            const next = requests[n + 1].messages;
            const k = current.length - 2;

            assert.equal(JSON.parse(current.at(-1).content).type, "run_status", `request ${n + 1} ends with run_status`);
            assert.ok(next.length > current.length, "the history grew");

            for (let index = 0; index <= k; index++) {
                assert.equal(JSON.stringify(next[index]), JSON.stringify(current[index]), `request ${n + 2} message ${index} differs from request ${n + 1}`);
            }
        }

        const remaining = requests.map(request => JSON.parse(request.messages.at(-1).content).run_remaining_ms);
        assert.ok(remaining[5] < remaining[1], "the live budget continues to decrease after plan sizing");
        const plans = requests.map(request => JSON.parse(request.messages.at(-1).content).plan);
        assert.ok(!plans[0].exists && plans[1].exists, "the plan reaches the model through run_status");
        console.log("  ok   messages[0..k] of request n+1 equal request n byte for byte; run_status moves");
    } catch (error) {
        failed++;
        console.log(`  FAIL stable prefix\n       ${error && error.stack || error}`);
    } finally {
        server.close();
    }

    console.log(`\n${1 - failed}/1 passed`);
    process.exit(failed ? 1 : 0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
