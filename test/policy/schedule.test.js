"use strict";

/*
|--------------------------------------------------------------------------
| Scheduled jobs (roadmap P5-07): the units
|--------------------------------------------------------------------------
|
|   cron: five fields in an IANA time zone, across DST, Feb 29, @aliases
|   store: validation, the hidden secret, history cap, HMAC check
|   approval: a job's { mode, threshold } answers approvals itself
|   scheduler: a due job runs, a missed one is skipped or run once, an
|   overlapping one is skipped, a failure is recorded and logged
|   tools: schedule_* act on the run's own project only
*/

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "schedule-units-"));

process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_VERBOSE = "0";

const REPO = path.resolve(__dirname, "..", "..");
const Cron = require(path.join(REPO, "agent", "schedule", "CronExpression"));
const Store = require(path.join(REPO, "agent", "schedule", "ScheduleStore"));
const { automaticAnswer, rateAction } = require(path.join(REPO, "agent", "policy", "ActionRisk"));
const createScheduler = require(path.join(REPO, "web", "server", "console", "scheduler"));
const scheduleTools = require(path.join(REPO, "agent", "tools", "schedule"));

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    } finally {
        /* a failed case does not leave its jobs to the next one */
        for (const job of Store.list()) Store.remove(job.id);
    }
}


const iso = ms => new Date(ms).toISOString();
const at = text => Date.parse(text);


function fakeShared({ busy = false, outcome = "done" } = {}) {

    const started = [];
    const events = [];
    const logged = [];
    const convs = new Map();
    let release = null;

    const shared = {
        runtime: { events: { emit: (type, payload) => events.push({ type, ...payload }) } },
        logs: {
            info: (source, message) => logged.push({ level: "info", source, message }),
            warn: (source, message) => logged.push({ level: "warn", source, message }),
            error: (source, message) => logged.push({ level: "error", source, message })
        },
        conversations: {
            busy: () => busy,
            get: projectId => convs.get(projectId) || null
        },
        startTask: (task, options) => {
            started.push({ task, options });
            return new Promise((resolve, reject) => {
                release = () => {
                    if (outcome === "throw") return reject(new Error("provider down"));
                    convs.set(options.projectId, { status: outcome, error: outcome === "failed" ? { message: "model error" } : null });
                    resolve();
                };
            });
        }
    };

    return { shared, started, events, logged, finish: () => release && release() };
}


async function main() {

    await test("cron: the next minute strictly after, in the job's time zone", async () => {

        assert.strictEqual(iso(Cron.next("30 9 * * *", at("2026-11-25T05:00:00Z"), "Asia/Tehran")), "2026-11-25T06:00:00.000Z");
        assert.strictEqual(iso(Cron.next("0 2 * * *", at("2026-11-25T02:00:00Z"), "UTC")), "2026-11-26T02:00:00.000Z", "strictly after");
        assert.strictEqual(iso(Cron.next("0 9 * * mon-fri", at("2026-11-27T10:00:00Z"), "UTC")), "2026-11-30T09:00:00.000Z", "Friday after 09:00 → Monday");
        assert.strictEqual(iso(Cron.next("0 0 29 2 *", at("2026-03-01T00:00:00Z"), "UTC")), "2028-02-29T00:00:00.000Z");
        assert.strictEqual(iso(Cron.next("@yearly", at("2026-06-01T00:00:00Z"), "UTC")), "2027-01-01T00:00:00.000Z");
        /* New York: 09:00 is 14:00 UTC in winter and 13:00 UTC in summer */
        assert.strictEqual(iso(Cron.next("0 9 * * *", at("2026-03-07T15:00:00Z"), "America/New_York")), "2026-03-08T13:00:00.000Z");
        const every15 = ["*", "15"].join("/");
        assert.strictEqual(iso(Cron.next(`${every15} * * * *`, at("2026-11-25T10:16:00Z"), "UTC")), "2026-11-25T10:30:00.000Z");
    });

    await test("cron: a bad expression or time zone is a 400 with a reason", async () => {

        for (const [expr, zone] of [["61 * * * *", "UTC"], ["* * *", "UTC"], ["0 9 * * *", "Mars/Olympus"], ["0 9 31 2 *", "UTC"]]) {
            assert.throws(() => Cron.validate(expr, zone), error => error.status === 400, `${expr} ${zone}`);
        }
    });

    await test("store: validated jobs, a secret never shown again, a capped history", async () => {

        assert.throws(() => Store.create({ name: "x", cron: "0 9 * * *", task: "t" }), /project_id is required/);
        assert.throws(() => Store.create({ name: "x", cron: "0 9 * * *", task: "t", project_id: "p", approval: { mode: "yolo" } }), /approval.mode/);

        const job = Store.create({ name: "Nightly", cron: "0 2 * * *", task: "run tests", project_id: "prj-a" }, { now: at("2026-11-25T00:00:00Z") });

        assert.match(job.id, /^sch_[0-9a-f]{8}$/);
        assert.deepStrictEqual(job.approval, { mode: "deny", threshold: "medium" }, "nobody is watching: refuse by default");
        assert.strictEqual(job.timezone, "UTC");
        /* Windows has no POSIX modes (a file there reads as 666) */
        if (process.platform !== "win32") assert.strictEqual((fs.statSync(Store.filePath()).mode & 0o777).toString(8), "600");

        const secret = Store.setWebhook(job.id, true);
        const view = Store.view(Store.get(job.id), { now: at("2026-11-25T00:00:00Z") });

        assert.strictEqual(view.webhook, true);
        assert.ok(!JSON.stringify(view).includes(secret), "the view never carries the secret");
        assert.strictEqual(view.next_run_at, "2026-11-25T02:00:00.000Z");

        const body = Buffer.from("{\"ref\":\"main\"}");
        const good = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

        assert.strictEqual(Store.verifySignature(Store.get(job.id), body, good), true);
        assert.strictEqual(Store.verifySignature(Store.get(job.id), Buffer.from("{}"), good), false);
        assert.strictEqual(Store.verifySignature(Store.get(job.id), body, "sha256=00"), false);
        assert.strictEqual(Store.verifySignature(Store.get(job.id), body, undefined), false);

        for (let index = 0; index < 25; index++) Store.recordRun(job.id, { trigger: "schedule", status: "done" });
        assert.strictEqual(Store.get(job.id).history.length, 20);

        Store.update(job.id, { enabled: false });
        assert.strictEqual(Store.view(Store.get(job.id)).next_run_at, null, "a job that is off has no next run");
        assert.strictEqual(Store.remove(job.id), true);
        assert.strictEqual(Store.get(job.id), null);
    });

    await test("approval: a job's policy answers for it; some approvals are never automatic", async () => {

        const edit = { tool: "fs_write", risk: "medium", rule: "fs_write_needs_approval" };
        const read = { tool: "fs_read", risk: "low", rule: "x" };

        assert.deepStrictEqual(automaticAnswer(read, { runPolicy: { mode: "deny", threshold: "medium" } }), { approved: true, mode: "risk" });
        assert.deepStrictEqual(automaticAnswer(edit, { runPolicy: { mode: "deny", threshold: "medium" } }), { approved: false, mode: "job deny" });
        assert.deepStrictEqual(automaticAnswer(edit, { runPolicy: { mode: "auto", threshold: "all" } }), { approved: true, mode: "job auto" });
        assert.deepStrictEqual(automaticAnswer(edit, { runPolicy: { mode: "prompt", threshold: "high" } }), { approved: true, mode: "risk" });
        assert.strictEqual(automaticAnswer(edit, { runPolicy: { mode: "prompt", threshold: "all" } }), null, "prompt asks the console");
        assert.strictEqual(automaticAnswer(edit, { threshold: "all" }), null, "an ordinary run asks as before");

        const crossProject = { tool: "fs_write", risk: "medium", rule: "cross_project_write" };
        assert.deepStrictEqual(automaticAnswer(crossProject, { runPolicy: { mode: "auto", threshold: "high" } }), { approved: false, mode: "job deny" });

        assert.strictEqual(rateAction({ tool: "schedule_create" }).risk, "high");
        assert.deepStrictEqual(automaticAnswer({ tool: "schedule_create", risk: "high", rule: "schedule_changes" }, { runPolicy: { mode: "auto", threshold: "all" } }), { approved: false, mode: "job deny" }, "a job cannot create jobs");
    });

    await test("scheduler: a due job runs with its approval policy; the end is recorded", async () => {

        const job = Store.create({ name: "Due", cron: "0 2 * * *", task: "report", project_id: "prj-a", approval: { mode: "auto", threshold: "high" } }, { now: at("2026-11-25T00:00:00Z") });
        const fake = fakeShared();
        const { scheduler } = createScheduler(fake.shared);

        scheduler.stop();
        scheduler.tick(at("2026-11-25T01:59:00Z"));
        assert.strictEqual(fake.started.length, 0, "not yet");

        scheduler.tick(at("2026-11-25T02:00:20Z"));
        assert.strictEqual(fake.started.length, 1);
        assert.deepStrictEqual(fake.started[0].options, { projectId: "prj-a", kind: "schedule", projectAccess: null, runFlags: { approvalPolicy: { mode: "auto", threshold: "high" } } });
        assert.strictEqual(scheduler.isRunning(job.id), true);
        assert.strictEqual(scheduler.view(Store.get(job.id)).running, true);

        scheduler.tick(at("2026-11-25T02:00:40Z"));
        assert.strictEqual(fake.started.length, 1, "the same slot runs once");

        fake.finish();
        await new Promise(resolve => setImmediate(resolve));

        assert.strictEqual(scheduler.isRunning(job.id), false);
        assert.deepStrictEqual(Store.get(job.id).history.map(entry => [entry.trigger, entry.status]), [["schedule", "done"]]);
        assert.deepStrictEqual(fake.events.map(event => `${event.type}:${event.status}`), ["schedule:run:started", "schedule:run:done"]);
        Store.remove(job.id);
    });

    await test("scheduler: a slot missed while down is skipped, or run once as catch-up", async () => {

        const skip = Store.create({ name: "Skip", cron: "0 2 * * *", task: "t", project_id: "prj-a" }, { now: at("2026-11-20T00:00:00Z") });
        const once = Store.create({ name: "Once", cron: "0 2 * * *", task: "t", project_id: "prj-b", missed: "run_once" }, { now: at("2026-11-20T00:00:00Z") });
        const fake = fakeShared();
        const { scheduler } = createScheduler(fake.shared);

        scheduler.stop();
        scheduler.tick(at("2026-11-25T12:00:00Z"));

        assert.strictEqual(Store.get(skip.id).history[0].status, "skipped");
        assert.match(Store.get(skip.id).history[0].detail, /missed at 2026-11-20T02:00:00.000Z/);
        assert.deepStrictEqual(fake.started.map(item => item.options.projectId), ["prj-b"], "five missed slots, one catch-up run");

        scheduler.tick(at("2026-11-25T12:01:00Z"));
        assert.strictEqual(fake.started.length, 1, "the cursor moved on: nothing more until tomorrow");

        fake.finish();
        await new Promise(resolve => setImmediate(resolve));
        assert.strictEqual(Store.get(once.id).history.at(-1).trigger, "catch-up");
        Store.remove(skip.id);
        Store.remove(once.id);
    });

    await test("scheduler: overlap is skipped and recorded; a failure is an error in the log", async () => {

        const job = Store.create({ name: "Busy", cron: "0 2 * * *", task: "t", project_id: "prj-a" });
        const busy = fakeShared({ busy: true });
        const first = createScheduler(busy.shared).scheduler;

        first.stop();
        assert.deepStrictEqual(first.fire(job, "manual"), { started: false, reason: "the project was busy with another run" });
        assert.strictEqual(Store.get(job.id).history.at(-1).status, "skipped");

        const failing = fakeShared({ outcome: "throw" });
        const second = createScheduler(failing.shared).scheduler;

        second.stop();
        assert.deepStrictEqual(second.fire(job, "webhook"), { started: true });
        assert.deepStrictEqual(second.fire(job, "webhook"), { started: false, reason: "the previous run is still going" });

        failing.finish();
        await new Promise(resolve => setImmediate(resolve));

        const last = Store.get(job.id).history.filter(entry => entry.trigger === "webhook" && entry.status !== "skipped").at(-1);
        assert.deepStrictEqual([last.status, last.detail], ["failed", "provider down"]);
        assert.ok(failing.logged.some(line => line.level === "error" && line.source === "schedule" && /failed: provider down/.test(line.message)));
        Store.remove(job.id);
    });

    await test("tools: schedule_* work on the run's own project only", async () => {

        const ctx = { projectContext: { projectId: "prj-a", workspaceRoot: DATA_HOME } };

        await assert.rejects(() => scheduleTools.schedule_list({}, {}), /belong to a project/);

        const created = await scheduleTools.schedule_create({ name: "Agent job", cron: "@daily", task: "summarize", timezone: "Asia/Tehran" }, ctx);
        assert.strictEqual(created.job.project_id, "prj-a");
        assert.strictEqual(Store.get(created.job.id).created_by, "agent");

        const other = Store.create({ name: "Other", cron: "@daily", task: "t", project_id: "prj-b" });
        assert.deepStrictEqual((await scheduleTools.schedule_list({}, ctx)).jobs.map(job => job.name), ["Agent job"]);
        await assert.rejects(() => scheduleTools.schedule_delete({ id: other.id }, ctx), /no scheduled job/);

        assert.strictEqual((await scheduleTools.schedule_delete({ id: created.job.id }, ctx)).deleted, true);
        Store.remove(other.id);
    });

    fs.rmSync(DATA_HOME, { recursive: true, force: true });

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
