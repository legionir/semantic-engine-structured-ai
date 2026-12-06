"use strict";

/*
|--------------------------------------------------------------------------
| Per-run state of concurrent projects (plan D7)
|--------------------------------------------------------------------------
|
| Two projects run at the same time, interleaving their model requests.
| Each run's runtime_stats (telemetry) shows only its own tool calls and
| changed files, and each project's journal holds only its own run.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const http = require("http");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "run-scope-"));
const ROOT_A = path.join(TMP, "a");
const ROOT_B = path.join(TMP, "b");
fs.mkdirSync(ROOT_A);
fs.mkdirSync(ROOT_B);

process.env.WORKSPACE_ROOT = path.join(TMP, "ws");
fs.mkdirSync(process.env.WORKSPACE_ROOT);
process.env.STRUCTURED_AI_DATA_HOME = path.join(TMP, "home");
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.JOURNAL_ENABLED = "true";
process.env.MAX_CONCURRENT_PROJECT_RUNS = "4";
process.env.PROCESS_SANDBOX_MODE = process.env.PROCESS_SANDBOX_MODE || "test";

const REPO = path.resolve(__dirname, "..", "..");
const MARKER = { a: "zzscopealpha", b: "zzscopebeta" };


const envelope = value => ({ version: "1.0", tool_calls: null, delegations: null, response: null, data: null, error: null, performed: null, ...value });
const tool = (id, name, args) => envelope({ action: "tool_call", tool_calls: [{ id, name, arguments: args, depends_on: [] }] });
const final = content => envelope({ action: "final", response: { type: "text", content } });


function startStub() {

    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", chunk => (body += chunk));
            req.on("end", () => {
                const parsed = JSON.parse(body || "{}");
                const text = JSON.stringify(parsed.messages || []);
                const marker = text.includes(MARKER.a) ? "a" : "b";
                const toolMessages = (parsed.messages || []).filter(message => message.role === "tool");
                const step = toolMessages.length;
                const reply =
                    step === 0 ? tool(`write_${marker}`, "fs_write", { path: `${marker}.out`, content: `${marker}\n` }) :
                    step === 1 ? tool(`stats_${marker}`, "runtime_stats", { include_recent: true }) :
                    final(`STATS ${toolMessages[1].content}`);
                /* b answers sooner, so the two runs' steps interleave */
                setTimeout(() => {
                    res.setHeader("content-type", "application/json");
                    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(reply) } }] }));
                }, marker === "a" ? 60 : 20);
            });
        });
        server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, close: () => new Promise(done => server.close(done)) }));
    });
}


function journalRecords(dataRoot) {

    const dir = path.join(dataRoot, "journal");
    const records = [];
    if (!fs.existsSync(dir)) return records;
    for (const day of fs.readdirSync(dir)) {
        for (const file of fs.readdirSync(path.join(dir, day))) {
            for (const line of fs.readFileSync(path.join(dir, day, file), "utf8").split("\n").filter(Boolean)) {
                records.push(JSON.parse(line));
            }
        }
    }
    return records;
}


function statsOf(answer) {

    const text = answer.response.content.replace(/^STATS /, "");
    const parsed = JSON.parse(text);
    return parsed.data || parsed.result || parsed;
}


async function main() {

    const stub = await startStub();
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${stub.port}/v1`;
    process.env.ENDPOINT_MAIN_MODEL = "stub-model";

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const registry = runtime.projects.registry();
    const prjA = registry.register({ id: "prj-scope-a", name: "A", rootPath: ROOT_A });
    const prjB = registry.register({ id: "prj-scope-b", name: "B", rootPath: ROOT_B });

    let failed = 0;
    try {
        const [a, b] = await Promise.all([
            runtime.runAgent({ projectId: prjA.id, task: `write ${MARKER.a}` }),
            runtime.runAgent({ projectId: prjB.id, task: `write ${MARKER.b}` })
        ]);

        assert.ok(fs.existsSync(path.join(ROOT_A, "a.out")) && fs.existsSync(path.join(ROOT_B, "b.out")));

        for (const [answer, own, other] of [[a, "a", "b"], [b, "b", "a"]]) {
            const stats = statsOf(answer);
            assert.deepEqual(stats.files_changed, [`${own}.out`], `${own}: ${JSON.stringify(stats.files_changed)}`);
            assert.equal(stats.total_calls, 1, `${own} sees only its own fs_write before this call`);
            const recent = JSON.stringify(stats.recent_calls || []);
            assert.ok(!recent.includes(`${other}.out`), `${own}'s recent calls hold ${other}'s`);
        }
        console.log("  ok   each run's runtime_stats holds only its own calls and files");

        const contexts = [prjA, prjB].map(project => runtime.projects.createProjectContext(registry.get(project.id)));
        for (const [context, own, other] of [[contexts[0], "a", "b"], [contexts[1], "b", "a"]]) {
            const records = journalRecords(context.dataRoot);
            assert.ok(records.length > 0, `${own} has a journal`);
            const runIds = new Set(records.map(record => record.run_id));
            assert.equal(runIds.size, 1, `${own}'s journal holds one run: ${[...runIds]}`);
            assert.ok(records.every(record => !JSON.stringify(record).includes(MARKER[other])), `${own}'s journal mentions ${other}`);
            assert.ok(records.some(record => String(record.task || "").includes(MARKER[own])));
        }
        console.log("  ok   each project's journal holds only its own run");
    } catch (error) {
        failed++;
        console.log(`  FAIL ${error.stack}`);
    }

    await stub.close();
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`\n${failed ? 0 : 2}/2 passed`);
    process.exit(failed ? 1 : 0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
