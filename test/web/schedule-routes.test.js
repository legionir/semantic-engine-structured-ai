"use strict";

/*
|--------------------------------------------------------------------------
| Scheduled jobs over real HTTP (roadmap P5-07)
|--------------------------------------------------------------------------
|
|   only the admin token creates, changes or deletes a job; a scoped token
|   sees only its projects' jobs; every change is an audit entry
|   Run now runs the task as a turn of the project's conversation, marked
|   "schedule", and its end lands in the job's history
|   the job's approval policy decides: deny refuses a write that needs
|   approval, auto allows it, with nobody asked either way
|   the webhook: off by default, a secret shown once, a body signed with
|   it starts a run, anything else is one 401
*/

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const WORKSPACE = temp("schedule-default-");
const ROOT_A = temp("schedule-a-");
const ROOT_B = temp("schedule-b-");
const DATA_HOME = temp("schedule-data-");
const SCOPED = "scoped-token-schedule-routes";

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.ENDPOINT_MAIN_MODEL = "test-model";
process.env.AGENT_APPROVAL = "prompt";
process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({
    [SCOPED]: { allowedProjects: ["prj-b"], permissions: ["project:read", "project:write"] }
});

const REPO = path.resolve(__dirname, "..", "..");
const results = [];
const sockets = new Set();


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


const envelope = payload => ({ role: "assistant", content: JSON.stringify({ version: "1.0", delegations: null, data: null, error: null, ...payload }) });
const final = text => envelope({ action: "final", tool_calls: null, response: { type: "text", content: text } });
const write = file => envelope({ action: "tool_call", response: null, tool_calls: [{ id: `c-${Date.now()}`, name: "fs_write", arguments: { path: file, content: "scheduled\n" }, depends_on: [] }] });


/* "[write name]" in the task: write the file first, then answer */
const model = http.createServer((req, res) => {

    let raw = "";

    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
        const messages = JSON.parse(raw || "{}").messages || [];
        const text = message => (typeof message.content === "string" ? message.content : JSON.stringify(message.content || ""));
        /* this turn only: the conversation's history holds earlier jobs' turns */
        const at = messages.findLastIndex(message => message.role === "user" && text(message).includes("[job]"));
        const wanted = at === -1 ? null : /\[write ([\w.]+)\]/.exec(text(messages[at]));
        const done = messages.slice(at + 1).some(message => message.role === "tool");

        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: wanted && !done ? write(wanted[1]) : final("job done") }] }));
    });
});

model.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
});


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const projects = require(path.join(REPO, "agent", "projects", "index.js"));

    projects.registry().register({ id: "prj-a", name: "A", rootPath: ROOT_A });
    projects.registry().register({ id: "prj-b", name: "B", rootPath: ROOT_B });

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;

    const api = async (method, url, body, { token = web.token } = {}) => {
        const response = await fetch(`${base}${url}`, {
            method,
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };

    const waitFor = async (check, label, ms = 20000) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
            const value = await check();
            if (value) return value;
            await new Promise(done => setTimeout(done, 100));
        }
        throw new Error(`timed out waiting for ${label}`);
    };

    const lastRun = async id => (await api("GET", "/api/schedules")).body.jobs.find(job => job.id === id)?.last_run;
    const ended = async (id, count) => waitFor(async () => {
        const job = (await api("GET", "/api/schedules")).body.jobs.find(item => item.id === id);
        return job && !job.running && job.history.length >= count ? job : null;
    }, `job ${id} to end`);

    const jobInput = (name, task, approval) => ({ name, project_id: "prj-a", cron: "0 3 * * *", timezone: "Asia/Tehran", task, approval });
    let denyJob;
    let autoJob;

    await test("only the admin changes jobs; a scoped token sees only its projects' jobs", async () => {

        const refused = await api("POST", "/api/schedules", jobInput("x", "[job]"), { token: SCOPED });
        assert.strictEqual(refused.status, 403);

        const unknown = await api("POST", "/api/schedules", { ...jobInput("x", "[job]"), project_id: "nope" });
        assert.strictEqual(unknown.status, 400);

        const badCron = await api("POST", "/api/schedules", { ...jobInput("x", "[job]"), cron: "every day" });
        assert.strictEqual(badCron.status, 400);

        denyJob = (await api("POST", "/api/schedules", jobInput("Deny writes", "[job] [write denied.txt]"))).body.job;
        autoJob = (await api("POST", "/api/schedules", jobInput("Auto writes", "[job] [write allowed.txt]", { mode: "auto", threshold: "all" }))).body.job;

        assert.deepStrictEqual(denyJob.approval, { mode: "deny", threshold: "medium" });
        assert.ok(denyJob.next_run_at);

        const admin = await api("GET", "/api/schedules");
        assert.strictEqual(admin.body.can_edit, true);
        assert.deepStrictEqual(admin.body.jobs.map(job => job.name), ["Deny writes", "Auto writes"]);

        const scoped = await api("GET", "/api/schedules", undefined, { token: SCOPED });
        assert.deepStrictEqual([scoped.body.can_edit, scoped.body.jobs.length], [false, 0]);

        const entries = (await api("GET", "/api/logs?source=audit")).body.entries;
        assert.ok(entries.some(entry => /schedule_create create/.test(entry.message)), JSON.stringify(entries.map(entry => entry.message)));
    });

    await test("Run now: a turn of the project's conversation, refused writes under deny", async () => {

        const run = await api("POST", `/api/schedules/${denyJob.id}/run`, {});
        assert.deepStrictEqual([run.status, run.body.started], [202, true]);

        const job = await ended(denyJob.id, 1);
        assert.strictEqual(job.last_run.trigger, "manual");
        assert.strictEqual(job.last_run.status, "done");
        assert.ok(!fs.existsSync(path.join(ROOT_A, "denied.txt")), "deny refused the write, and nobody was asked");

        const snapshot = (await api("GET", "/api/state?project=prj-a")).body;
        const messages = snapshot.messages || snapshot.session?.messages || [];
        assert.ok(messages.some(message => message.kind === "schedule" && message.content.includes("[write denied.txt]")), "the task is marked as a scheduled one");
        assert.strictEqual((await api("GET", "/api/approvals")).body.pending?.length || 0, 0);
    });

    await test("auto approves the write; the job's end lands in its history", async () => {

        await api("POST", `/api/schedules/${autoJob.id}/run`, {});
        await ended(autoJob.id, 1);

        assert.strictEqual(fs.readFileSync(path.join(ROOT_A, "allowed.txt"), "utf8"), "scheduled\n");
        assert.strictEqual((await lastRun(autoJob.id)).status, "done");
    });

    await test("the webhook: a secret once, a signed body runs the job, anything else is 401", async () => {

        const hookUrl = `${base}/hooks/schedules/${autoJob.id}`;
        const body = JSON.stringify({ ref: "refs/heads/main" });

        const off = await fetch(hookUrl, { method: "POST", body, headers: { "x-hub-signature-256": "sha256=00" } });
        assert.strictEqual(off.status, 401, "off by default");

        const scoped = await api("POST", `/api/schedules/${autoJob.id}/webhook`, { enabled: true }, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);

        const on = await api("POST", `/api/schedules/${autoJob.id}/webhook`, { enabled: true });
        assert.strictEqual(on.status, 200);
        assert.match(on.body.secret, /^[0-9a-f]{48}$/);
        assert.strictEqual(on.body.path, `/hooks/schedules/${autoJob.id}`);
        assert.ok(!JSON.stringify((await api("GET", "/api/schedules")).body).includes(on.body.secret), "never listed again");

        const sign = text => `sha256=${crypto.createHmac("sha256", on.body.secret).update(text).digest("hex")}`;

        const forged = await fetch(hookUrl, { method: "POST", body, headers: { "x-hub-signature-256": sign("other") } });
        assert.strictEqual(forged.status, 401);

        const missing = await fetch(`${base}/hooks/schedules/sch_00000000`, { method: "POST", body, headers: { "x-hub-signature-256": sign(body) } });
        assert.strictEqual(missing.status, 401, "an unknown job answers like a bad signature");

        const good = await fetch(hookUrl, { method: "POST", body, headers: { "x-hub-signature-256": sign(body), "content-type": "application/json" } });
        assert.strictEqual(good.status, 202);

        const job = await ended(autoJob.id, 2);
        assert.strictEqual(job.last_run.trigger, "webhook");
    });

    await test("off, then deleted: a job that is off has no next run; delete is final", async () => {

        const off = await api("PATCH", `/api/schedules/${denyJob.id}`, { enabled: false });
        assert.deepStrictEqual([off.status, off.body.job.enabled, off.body.job.next_run_at], [200, false, null]);

        const scoped = await api("DELETE", `/api/schedules/${denyJob.id}`, undefined, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);

        assert.strictEqual((await api("DELETE", `/api/schedules/${denyJob.id}`)).status, 200);
        assert.strictEqual((await api("POST", `/api/schedules/${denyJob.id}/run`, {})).status, 404);
    });

    await web.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => model.close(resolve));

    removeTempDirs([WORKSPACE, ROOT_A, ROOT_B, DATA_HOME]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} schedule route checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
