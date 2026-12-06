"use strict";

/*
|--------------------------------------------------------------------------
| The console's own queue, and editing / deleting a sent message
|--------------------------------------------------------------------------
|
| - With no project selected, a message sent while a task runs waits in the
|   console's queue (it used to be refused with 409, and the box kept it);
|   the queue is editable, a Stop pauses it and resume starts it.
| - Editing a sent message takes the conversation back to just before it
|   and runs the new words: the transcript and the model's history lose
|   the old message and everything after it. Deleting stops there.
| - The provider never receives the runtime's own message fields
|   (turn_id), which strict OpenAI-compatible servers refuse with 422.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const { removeTempDirs } = require("../helpers/cleanup");
const http = require("http");
const os = require("os");
const path = require("path");

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const WORKSPACE = temp("edit-default-");
const PROJECT_ROOT = temp("edit-prj-");
const DATA_HOME = temp("edit-data-");

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.ENDPOINT_MAIN_MODEL = "test-model";
process.env.AGENT_APPROVAL = "auto";
process.env.PROCESS_SANDBOX_MODE = "test";

const REPO = path.resolve(__dirname, "..", "..");

const requests = [];
const sockets = new Set();


const textOf = message =>
    typeof message.content === "string" ? message.content : JSON.stringify(message.content || "");


/* the operator's words of this turn: the last user message that is not runtime context */
function taskOf(messages) {

    for (let index = messages.length - 1; index >= 0; index--) {
        const text = textOf(messages[index]);
        if (messages[index].role === "user" && !text.startsWith("{")) return text;
    }

    return "";
}


const model = http.createServer((req, res) => {

    let raw = "";

    req.on("data", chunk => (raw += chunk));

    req.on("end", () => {

        const body = JSON.parse(raw || "{}");
        const task = taskOf(body.messages || []);

        requests.push(body);

        const content = JSON.stringify({
            version: "1.0",
            delegations: null,
            data: null,
            error: null,
            action: "final",
            tool_calls: null,
            response: { type: "text", content: `done: ${task.slice(-40)}` }
        });

        setTimeout(() => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
        }, task.includes("[slow]") ? 1500 : 100);
    });
});

model.on("connection", socket => {

    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
});


const results = [];

async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.stack}`);
    }
}


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));

    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const projects = require(path.join(REPO, "agent", "projects", "index.js"));

    projects.registry().register({ id: "prj-edit", name: "EDIT", rootPath: PROJECT_ROOT });

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));

    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { "content-type": "application/json", authorization: `Bearer ${web.token}` };

    const api = async (method, url, body) => {

        const response = await fetch(`${base}${url}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });

        return { status: response.status, body: await response.json() };
    };

    const waitFor = async (check, label, ms = 20000) => {

        const deadline = Date.now() + ms;

        while (Date.now() < deadline) {
            const value = await check();
            if (value) return value;
            await new Promise(done => setTimeout(done, 80));
        }

        throw new Error(`timed out waiting for ${label}`);
    };

    const consoleState = async () => (await api("GET", "/api/state")).body;

    /* the snapshot a project's stream starts from */
    const projectState = async projectId => {

        const controller = new AbortController();
        const response = await fetch(`${base}/api/events?projectId=${encodeURIComponent(projectId)}`, {
            headers,
            signal: controller.signal
        });
        const decoder = new TextDecoder();
        let buffer = "";

        try {
            for await (const chunk of response.body) {
                buffer += decoder.decode(chunk, { stream: true });
                const end = buffer.indexOf("\n\n");
                if (end !== -1) {
                    const line = buffer.slice(0, end).split("\n").find(entry => entry.startsWith("data: "));
                    return JSON.parse(line.slice("data: ".length)).snapshot;
                }
            }
        } finally {
            controller.abort();
        }

        throw new Error("the stream closed before its snapshot");
    };

    /* idle, and nothing left to start from the console's queue */
    const consoleSettled = () =>
        waitFor(async () => {
            const state = await consoleState();
            return state.status !== "running" && (!state.queue || state.queue.items.length === 0 || state.queue.paused)
                ? state
                : null;
        }, "the console to settle");

    const userMessages = state => state.messages.filter(message => message.role === "user");
    const userTexts = state => userMessages(state).map(message => message.content);

    /* every user text the model was shown in its latest request */
    const lastRequestTexts = () =>
        requests[requests.length - 1].messages.filter(message => message.role === "user").map(textOf);


    await test("a message sent while the console runs waits in its queue, editable, and runs next", async () => {

        assert.equal((await api("POST", "/api/tasks", { task: "[slow] first" })).status, 202);
        await waitFor(async () => (await consoleState()).status === "running", "the console running");

        const queued = await api("POST", "/api/tasks", { task: "second" });

        assert.equal(queued.status, 202);
        assert.equal(queued.body.queued, true);
        assert.equal(queued.body.queued_message.text, "second");

        const refused = await api("POST", "/api/tasks", { task: "no queue", queue: false });
        assert.equal(refused.status, 409, "queue:false keeps the historical refusal");

        const listed = await api("GET", "/api/queue");
        assert.equal(listed.status, 200);
        assert.equal(listed.body.project_id, null);
        assert.deepStrictEqual(listed.body.items.map(item => item.text), ["second"]);

        const edited = await api("PATCH", `/api/queue/${listed.body.items[0].id}`, { text: "second-edited" });
        assert.equal(edited.status, 200);
        assert.equal(edited.body.item.text, "second-edited");
        assert.equal((await api("DELETE", "/api/queue/missing")).status, 404);

        const state = await waitFor(async () => {
            const current = await consoleSettled();
            return userTexts(current).includes("second-edited") && current.status === "done" ? current : null;
        }, "the queued message to run");

        assert.deepStrictEqual(userTexts(state), ["[slow] first", "second-edited"]);
        assert.equal(state.queue.items.length, 0);
    });

    await test("a Stop pauses the console's queue; resume starts the waiting message", async () => {

        assert.equal((await api("POST", "/api/tasks", { task: "[slow] stopped" })).status, 202);
        await waitFor(async () => (await consoleState()).status === "running", "the console running");

        assert.equal((await api("POST", "/api/tasks", { task: "after the stop" })).body.queued, true);
        assert.equal((await api("POST", "/api/cancel")).status, 200);

        const paused = await consoleSettled();

        assert.equal(paused.status, "cancelled");
        assert.equal(paused.queue.paused, true);
        assert.equal(paused.queue.items.length, 1);
        assert.ok(!userTexts(paused).includes("after the stop"), "a paused queue starts nothing");

        const resumed = await api("POST", "/api/queue/resume");
        assert.equal(resumed.body.started, true);

        await waitFor(async () => {
            const current = await consoleSettled();
            return current.status === "done" && userTexts(current).includes("after the stop");
        }, "the resumed message to run");
    });

    await test("editing a sent message rewinds the conversation to it and regenerates from there", async () => {

        assert.equal((await api("POST", "/api/clear")).status, 200);

        for (const task of ["alpha", "beta", "gamma"]) {
            assert.equal((await api("POST", "/api/tasks", { task })).status, 202);
            await waitFor(async () => {
                const current = await consoleSettled();
                return current.status === "done" && userTexts(current).includes(task);
            }, `${task} to finish`);
        }

        const before = await consoleState();
        const beta = userMessages(before).find(message => message.content === "beta");

        assert.ok(beta && beta.turn_id, "a sent message carries its turn");

        const sent = requests.length;
        const edited = await api("POST", "/api/rewind", { turn_id: beta.turn_id, text: "beta-edited" });

        assert.equal(edited.status, 202);
        assert.equal(edited.body.rewound, true);
        assert.equal(edited.body.started, true);
        assert.equal(edited.body.removed_turns, 2);

        const after = await waitFor(async () => {
            const current = await consoleSettled();
            return current.status === "done" && userTexts(current).includes("beta-edited") ? current : null;
        }, "the edited message to run");

        assert.deepStrictEqual(userTexts(after), ["alpha", "beta-edited"]);
        assert.ok(after.messages.some(message => message.role === "assistant" && /done: beta-edited/.test(message.content)));
        assert.ok(!after.messages.some(message => /gamma/.test(message.content || "")), "later turns are gone");

        assert.ok(requests.length > sent, "the edit ran a new request");
        const shown = lastRequestTexts();
        assert.ok(shown.includes("alpha"), "the history before the edit is kept");
        assert.ok(!shown.includes("beta") && !shown.includes("gamma"), "the model no longer sees the old turns");
    });

    await test("deleting a sent message removes it and everything after; nothing runs", async () => {

        const before = await consoleState();
        const alpha = userMessages(before).find(message => message.content === "alpha");
        const sent = requests.length;

        const removed = await api("POST", "/api/rewind", { turn_id: alpha.turn_id });

        assert.equal(removed.status, 200);
        assert.equal(removed.body.started, false);

        const after = await consoleState();
        assert.deepStrictEqual(userTexts(after), []);
        /* a notice from before the first message (a host warning) may stay; no turn does */
        const left = after.messages.filter(message => message.role === "user" || message.role === "assistant" || message.turn_id);
        assert.equal(left.length, 0, JSON.stringify(after.messages).slice(0, 600));
        assert.equal(requests.length, sent, "a delete runs nothing");

        assert.equal((await api("POST", "/api/tasks", { task: "fresh start" })).status, 202);
        await waitFor(async () => {
            const current = await consoleSettled();
            return current.status === "done" && userTexts(current).includes("fresh start");
        }, "the next task");

        assert.deepStrictEqual(lastRequestTexts().filter(text => !text.startsWith("{")), ["fresh start"]);
    });

    await test("a rewind is refused while a task runs, for an unknown turn and without a turn", async () => {

        const state = await consoleState();
        const turn = userMessages(state)[0].turn_id;

        assert.equal((await api("POST", "/api/rewind", {})).status, 400);
        assert.equal((await api("POST", "/api/rewind", { turn_id: "turn-missing" })).status, 404);

        assert.equal((await api("POST", "/api/tasks", { task: "[slow] busy" })).status, 202);
        await waitFor(async () => (await consoleState()).status === "running", "the console running");

        assert.equal((await api("POST", "/api/rewind", { turn_id: turn, text: "x" })).status, 409);

        await consoleSettled();
    });

    await test("a project's sent message is edited the same way", async () => {

        for (const task of ["p-one", "p-two"]) {
            assert.equal((await api("POST", "/api/projects/prj-edit/tasks", { task })).status, 202);
            await waitFor(async () => {
                const current = (await projectState("prj-edit"));
                return current.status === "done" && userTexts(current).includes(task);
            }, `${task} to finish`);
        }

        const before = (await projectState("prj-edit"));
        const two = userMessages(before).find(message => message.content === "p-two");

        const edited = await api("POST", "/api/projects/prj-edit/rewind", { turn_id: two.turn_id, text: "p-two-edited" });
        assert.equal(edited.status, 202, JSON.stringify({ body: edited.body, transcript: before.messages }).slice(0, 1200));
        assert.equal(edited.body.project_id, "prj-edit");

        const after = await waitFor(async () => {
            const current = (await projectState("prj-edit"));
            return current.status === "done" && userTexts(current).includes("p-two-edited") ? current : null;
        }, "the project's edited message to run");

        assert.deepStrictEqual(userTexts(after), ["p-one", "p-two-edited"]);
        assert.ok(!lastRequestTexts().includes("p-two"));
    });

    await test("the provider never receives the runtime's own message fields", async () => {

        assert.ok(requests.length > 0);

        for (const body of requests) {
            for (const message of body.messages || []) {
                assert.ok(!("turn_id" in message), "turn_id stays in the runtime");
                assert.ok(!("at" in message) && !("kind" in message), "transcript fields stay in the runtime");
            }
        }
    });

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} passed`);

    try {
        if (typeof web.closeAllConnections === "function") web.closeAllConnections();
        await Promise.race([new Promise(done => web.close(done)), new Promise(done => setTimeout(done, 1000))]);
        await runtime.shutdown?.();
    } catch {
        /* best effort */
    }

    for (const socket of sockets) {
        socket.destroy();
    }

    model.close();

    await removeTempDirs(runtime, WORKSPACE, PROJECT_ROOT, DATA_HOME);

    process.exit(failed === 0 ? 0 : 1);
}

main().catch(error => {

    console.error(error);
    process.exit(1);
});
