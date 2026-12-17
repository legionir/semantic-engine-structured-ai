"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const route = require("../../web/server/routes/project-runs");
const jobsFor = require("../../web/server/console/project-jobs");
const { snapshot } = require("../../web/server/console/admission-observation");

async function main() {
    const flag = "AGENT_OS_OBSERVE_PROJECT_ADMISSION";
    const original = process.env[flag];
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "admission-observer-fixture-"));
    const projectId = "prj-benign-fixture";
    const state = { projectId: null };
    const ticket = Object.freeze({ fixture: true });
    const queue = [], starts = [], cancellations = [];
    let busy = false, updating = false, decision = "start", admissions = 0;
    const shared = {
        state, conversations: new Map(), requestReasoningEffort: () => "low", requestRunFlags: () => ({ fixture: true }),
        approvalStore: Object.freeze({ hold: "unchanged" }),
        updater: { refuses: () => updating },
        runtime: {
            settings: { get: () => home }, runManager: { activeRuns: () => [{ projectId, runId: "fixture-run" }] },
            runScheduler: { admit(id) { assert.equal(id, projectId); admissions++; return { decision, ticket }; }, cancelQueued: () => 0 },
            cancelRunById: id => cancellations.push(id)
        },
        projectSlotBusy: () => busy,
        async startTask(task, options) { starts.push({ task, options }); },
        projectQueue: {
            enabled: () => true,
            add(id, task, options) {
                assert.equal(id, projectId);
                if (queue.length >= 2) throw Object.assign(new Error("Fixture queue is full"), { status: 429 });
                const item = { task, options };
                queue.push(item);
                return item;
            },
            view: () => ({ items: queue }),
            clear: () => { const count = queue.length; queue.length = 0; return count; }
        }
    };
    async function call(body, { unauthorized, failObserve, suffix = "/tasks" } = {}) {
        const req = Readable.from([JSON.stringify(body)]);
        req.method = "POST";
        let status, payload;
        const res = {
            writeHead(code) { status = code; },
            end(value) {
                payload = JSON.parse(value);
                if (failObserve) Object.defineProperty(shared, "state", { configurable: true, get() { throw new Error("fixture observer failure"); } });
            }
        };
        try {
            assert.equal(await route(shared, { req, res, claims: { master: false } }, {
                projectId, suffix,
                requireAccess(id, scope) {
                    assert.equal(id, projectId);
                    assert.equal(scope, "project:write");
                    if (unauthorized) throw Object.assign(new Error("Fixture access denied"), { status: 403 });
                },
                requireRecord: () => ({ id: projectId })
            }), true);
            return { status, payload };
        } finally {
            if (failObserve) Object.defineProperty(shared, "state", { configurable: true, writable: true, value: state });
        }
    }
    const send = (options, task = "benign fixture task") => call({ task }, options);
    try {
        delete process.env[flag];
        assert.equal((await send()).status, 202);
        assert.equal(snapshot(state), null);
        process.env[flag] = "1";
        assert.equal((await send()).status, 202);
        assert.equal((await send({ failObserve: true })).status, 202);
        decision = "queue";
        assert.equal((await send()).payload.queued, true);
        decision = "reject";
        const schedulerFull = await send();
        assert.equal(schedulerFull.status, 429);
        assert.equal(schedulerFull.payload.code, "RUN_QUEUE_FULL");
        updating = true;
        assert.equal((await send()).status, 503);
        updating = false;
        busy = true;
        assert.equal((await call({ task: "fixture", queue: false })).status, 409);
        assert.equal((await send({}, "first fixture")).status, 202);
        assert.equal((await send({}, "second fixture")).status, 202);
        const projectQueueFull = await send();
        assert.equal(projectQueueFull.status, 429);
        assert.equal(projectQueueFull.payload.code, "PROJECT_QUEUE_FULL");
        assert.equal((await call({ task: "" })).status, 400);
        await assert.rejects(send({ unauthorized: true }), { status: 403 });
        assert.equal((await call({}, { suffix: "/cancel" })).status, 200);
        assert.deepEqual(cancellations, ["fixture-run"]);
        assert.deepEqual(queue.map(item => item.task), ["first fixture", "second fixture"]);
        assert.deepEqual(queue.map(item => item.options.projectAccess), [{ projectId }, { projectId }]);
        assert.equal(admissions, 5);
        assert.equal(starts.length, 4);
        assert.ok(starts.every(item => item.options.schedulerTicket === ticket && item.options.projectAccess.projectId === projectId));
        assert.deepEqual(shared.approvalStore, { hold: "unchanged" });
        const view = snapshot(state);
        assert.deepEqual(view, { schemaVersion: 1, source: "console-project-admission", dropped: 1, counts: {
            start: 1, schedulerQueue: 1, projectQueue: 2, busy: 1, updating: 1, schedulerFull: 1, projectQueueFull: 1
        } });
        assert.throws(() => { view.counts.start = 500; }, TypeError);
        assert.equal(snapshot({}).counts.start, 0);
        const jobs = jobsFor(shared);
        await jobs.flush();
        assert.equal(jobs.view(projectId).jobs.length, 6);
        assert.deepEqual(fs.readdirSync(home), ["console-jobs.json"]);
        delete process.env[flag];
        assert.equal(snapshot(state), null);
        console.log("1/1 passive admission route contract passed");
    } finally {
        if (original === undefined) delete process.env[flag];
        else process.env[flag] = original;
        fs.rmSync(home, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
