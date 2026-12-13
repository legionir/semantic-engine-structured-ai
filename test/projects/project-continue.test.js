"use strict";

/*
|--------------------------------------------------------------------------
| AUTO_CONTINUE keeps the project (plan phase 6 / step 2)
|--------------------------------------------------------------------------
|
| A console run started for project prj-a that continues on its own must run
| every later cycle for prj-a too, and it must judge "is the plan finished?"
| by prj-a's plan, not by the default project's.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const { removeTempDirs } = require("../helpers/cleanup");
const { waitFor } = require("../helpers/wait-for");
const os = require("os");
const http = require("http");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "proj-cont-default-"));
const PROJECT_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "proj-cont-a-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "proj-cont-data-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_APPROVAL = "auto";


function reply(payload) {

    return {
        role: "assistant",
        content: JSON.stringify({
            version: "1.0",
            delegations: null,
            data: null,
            error: null,
            ...payload
        })
    };
}

const final = text =>
    reply({
        action: "final",
        tool_calls: null,
        response: { type: "text", content: text }
    });

const call = (name, args) =>
    reply({
        action: "tool_call",
        tool_calls: [{ id: `c-${name}`, name, arguments: args, depends_on: [] }],
        response: null
    });


function startModelStub(handler) {

    return new Promise(resolve => {

        const requests = [];

        const server = http.createServer((req, res) => {

            let body = "";

            req.on("data", chunk => (body += chunk));

            req.on("end", async () => {

                const parsed = JSON.parse(body || "{}");

                requests.push(parsed);

                res.setHeader("content-type", "application/json");
                try {
                    res.end(JSON.stringify({ choices: [{ message: await handler(parsed) }] }));
                } catch {
                    res.statusCode = 500;
                    res.end(JSON.stringify({ error: "test model failed" }));
                }
            });
        });

        server.listen(0, "127.0.0.1", () =>
            resolve({
                requests,
                port: server.address().port,
                close: () => new Promise(done => server.close(done))
            })
        );
    });
}


const messagesOf = request => request.messages || [];

const projectIdIn = request => {

    for (const message of messagesOf(request)) {

        if (
            typeof message.content === "string" &&
            message.content.includes("\"type\":\"project_context\"")
        ) {
            const match = message.content.match(/"id":"([^"]+)"/);
            return match ? match[1] : null;
        }
    }

    return null;
};

const planIn = request => {

    for (const message of messagesOf(request)) {

        if (
            typeof message.content === "string" &&
            message.content.startsWith("{") &&
            message.content.includes("\"run_status\"")
        ) {
            /* plan P2: the plan is live state, in run_status */
            return JSON.parse(message.content).plan || {};
        }
    }

    return {};
};


async function main() {

    let releaseBudgetResponse;
    const budgetResponse = new Promise(resolve => { releaseBudgetResponse = resolve; });
    const budgetRequests = [];
    const stub = await startModelStub(async request => {

        if (messagesOf(request).some(message => message.role === "user" && message.content === "extend this fixture run")) {
            budgetRequests.push(request);
            if (budgetRequests.length === 1) {
                await budgetResponse;
                return call("fs_list", { path: "." });
            }
            return final("updated fixture deadline");
        }

        const latest = messagesOf(request).findLast(message => message.role === "user" && message.content === "chat terminal fixture");
        if (latest) return final("matched chat fixture");

        const plan = planIn(request);

        if (!plan.exists) {

            return call("plan_set", {
                objective: "two small things",
                phases: [
                    {
                        id: "P1",
                        title: "work",
                        steps: [
                            { id: "P1.1", title: "one" },
                            { id: "P1.2", title: "two" }
                        ]
                    }
                ]
            });
        }

        if (messagesOf(request).some(message => message.role === "tool")) {

            return final("one step done, stopping this run");
        }

        if (plan.next_step) {

            return call("plan_update", {
                updates: [
                    { id: plan.next_step.id, status: "done", evidence: "finished in this cycle" }
                ]
            });
        }

        return final("nothing open");
    });

    process.env.AGENT_BASE_URL = `http://127.0.0.1:${stub.port}/v1`;
    process.env.ENDPOINT_MAIN_MODEL = "test-model";

    const projects = require(path.join(REPO_ROOT, "agent", "projects", "index.js"));

    projects.registry().register({ id: "prj-a", name: "Project A", rootPath: PROJECT_ROOT });

    const runtime = require(path.join(REPO_ROOT, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO_ROOT, "web", "server.js"));
    const planTools = require(path.join(REPO_ROOT, "agent", "tools", "planning"));

    const server = createServer(runtime, {});
    const address = await server.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = server.token;

    const api = async (method, url, body) => {

        const response = await fetch(`${baseUrl}${url}`, {
            method,
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${token}`
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });

        return { status: response.status, body: await response.json() };
    };

    assert.equal((await api("POST", "/api/settings", { key: "AUTO_CONTINUE", value: true })).status, 200);
    assert.equal((await api("POST", "/api/settings", { key: "MAX_PLAN_CONTINUATIONS", value: 0 })).status, 200);

    const events = [];
    const onEvent = event => events.push(event);
    runtime.events.bus.on("event", onEvent);

    const started = await api("POST", "/api/projects/prj-a/tasks", { task: "do the whole plan" });

    assert.strictEqual(started.status, 202);

    const projectPlan = () => {

        const context = runtime.resolveRunProjectContext({ projectId: "prj-a" });

        return runtime.runWithProject(context, () => planTools._summarise(planTools._loadPlan()));
    };

    let ok = true;
    let message = "";

    try {

        assert.equal(typeof started.body.job_id, "string");
        const planStatusUrl = `/api/projects/prj-a/jobs/${started.body.job_id}`;
        let finishedPlan;
        await waitFor(async () => {
            const response = await api("GET", planStatusUrl);
            assert.equal(response.status, 200);
            if (["failed", "cancelled"].includes(response.body.status)) {
                assert.fail(`plan job ended ${response.body.status}`);
            }
            if (response.body.status !== "done") return false;
            finishedPlan = response.body;
            return true;
        }, { label: "the exact plan job to finish", timeoutMs: 25000 });

        const plan = projectPlan();

        assert.strictEqual(plan.complete, true, "the project's plan was never completed by the auto cycles");
        assert.strictEqual(plan.done, 2);

        const ids = stub.requests.map(projectIdIn);

        const starts = events.filter(e => e.type === "run:start");
        const ends = events.filter(e => e.type === "run:end");
        assert.ok(new Set(starts.map(e => e.run_id)).size >= 2, "expected multiple distinct run IDs");
        assert.ok([...starts, ...ends].every(e => e.project_id === "prj-a"));
        assert.deepEqual(ends.map(e => [e.run_id, e.turn_id]), starts.map(e => [e.run_id, e.turn_id]));
        assert.equal(finishedPlan.run_id, ends.at(-1).run_id);
        assert.equal(finishedPlan.project_id, "prj-a");
        assert.ok(ids.every(id => id === "prj-a"), `every cycle must run for prj-a, saw: ${JSON.stringify(ids)}`);

        const beforeChat = events.length;
        const chat = await api("POST", "/api/projects/prj-a/chat", { message: "chat terminal fixture" });
        assert.equal(chat.status, 202);
        assert.equal(typeof chat.body.job_id, "string");
        const chatStatus = `/api/projects/prj-a/jobs/${chat.body.job_id}`;
        const limit = Date.now() + 5000;
        let finished;
        do {
            const response = await api("GET", chatStatus);
            assert.equal(response.status, 200);
            finished = response.body;
            if (!["queued", "running"].includes(finished.status)) break;
            await new Promise(resolve => setTimeout(resolve, 20));
        } while (Date.now() < limit);
        assert.equal(finished.status, "done");
        assert.equal(finished.project_id, "prj-a");
        const scoped = events.slice(beforeChat).filter(event => event.run_id === finished.run_id);
        const chatStart = scoped.find(event => event.type === "run:start");
        assert.equal(chatStart?.task, "chat terminal fixture");
        const chatEnd = scoped.find(event => event.type === "run:end");
        assert.equal(chatEnd?.turn_id, chatStart.turn_id);
        assert.equal(chatEnd?.ok, true);
        assert.equal(chatEnd?.action.response.content, "matched chat fixture");

        assert.equal((await api("POST", "/api/settings", { key: "MAX_RUN_MS", value: 30000 })).status, 200);
        const extendedJob = await api("POST", "/api/projects/prj-a/chat", { message: "extend this fixture run" });
        assert.equal(extendedJob.status, 202);
        await waitFor(() => budgetRequests.length === 1, { label: "the first model request", timeoutMs: 5000 });
        const jobUrl = `/api/projects/prj-a/jobs/${extendedJob.body.job_id}`;
        const active = (await api("GET", jobUrl)).body;
        assert.equal(active.status, "running");
        const original = runtime.runManager.get(active.run_id);
        assert.ok(original?.started_at);
        const extension = await api("POST", "/api/runs/extend-budget", { run_id: active.run_id });
        assert.equal(extension.status, 200);
        assert.equal(extension.body.run_id, active.run_id);
        assert.equal(extension.body.deadline_at_ms, original.started_at + 210000);
        assert.equal(runtime.settings.get("MAX_RUN_MS"), 30000);
        releaseBudgetResponse();
        await waitFor(async () => {
            const status = await api("GET", jobUrl);
            return status.body.status === "done" && status.body.run_id === active.run_id;
        }, { label: "extended project run to finish", timeoutMs: 5000 });
        const remaining = request => messagesOf(request).map(message => {
            try { return JSON.parse(message.content)?.run_remaining_ms; } catch { return undefined; }
        }).findLast(Number.isFinite);
        assert.equal(budgetRequests.length, 2);
        assert.ok(remaining(budgetRequests[0]) <= 30000 && remaining(budgetRequests[0]) > 0);
        assert.ok(remaining(budgetRequests[1]) > 180000);
        console.log("  ok   extending a live scoped run changes its next deadline, not the global setting");

        console.log("  ok   auto-continue cycles all run for the same project and complete that project's plan");

    } catch (error) {

        ok = false;
        message = error.message;
        console.log("  FAIL auto-continue cycles all run for the same project and complete that project's plan");
        console.log(`       ${message}`);
    } finally {
        releaseBudgetResponse();
        runtime.events.bus.off("event", onEvent);
    }

    console.log(`\n${ok ? 2 : 0}/2 passed`);

    try {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        await Promise.race([new Promise(done => server.close(done)), new Promise(done => setTimeout(done, 1000))]);
        await runtime.shutdown?.();
    } catch {
        /* best effort */
    }

    await stub.close();

    await removeTempDirs(runtime, WORKSPACE, PROJECT_ROOT, DATA_HOME);

    process.exit(ok ? 0 : 1);
}


main().catch(error => {

    console.error(error);
    process.exit(1);
});
