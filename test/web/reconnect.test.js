"use strict";

/*
|--------------------------------------------------------------------------
| Reconnecting a console stream (plan U5)
|--------------------------------------------------------------------------
|
| A busy run fills the event buffer; trimming must not take a turn's steps
| or its "files changed" button with it. A browser that reconnects names
| the last event it drew and gets only what is new; the server and the
| browser trim by the same rule and the same cap. A client over the API
| rate limit is told when to come back (S2-4 / B4).
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { removeTempDirs } = require("../helpers/cleanup");

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const WORKSPACE = temp("reconnect-ws-");
const DATA_HOME = temp("reconnect-data-");

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.ENDPOINT_MAIN_MODEL = "test-model";
process.env.AGENT_APPROVAL = "auto";
process.env.MAX_CONSOLE_EVENTS = "500";
process.env.RUN_SNAPSHOTS = "true";

/* a repository, so the run's changes are summed up (run:snapshot) */
for (const args of [["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]]) {
    require("child_process").execFileSync("git", args, { cwd: WORKSPACE });
}

const REPO = path.resolve(__dirname, "..", "..");
const retention = require(path.join(REPO, "web", "server", "console", "event-retention.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


function reply(payload) {
    return {
        role: "assistant",
        content: JSON.stringify({ version: "1.0", delegations: null, data: null, error: null, ...payload })
    };
}


/* the model writes one file, then answers */
const model = http.createServer((req, res) => {

    let raw = "";
    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        const tools = (body.messages || []).filter(message => message.role === "tool").length;
        const message = tools > 0
            ? reply({ action: "final", tool_calls: null, response: { type: "text", content: "written" } })
            : reply({
                action: "tool_call",
                response: null,
                tool_calls: [{ id: "c1", name: "fs_write", arguments: { path: "note.txt", content: "hi\n" }, depends_on: [] }]
            });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
});


test("trimming keeps the events a turn on screen is drawn from", () => {

    const events = [];
    let seq = 0;
    for (const type of ["agent:iteration", "tool:start", "tool:end", "run:snapshot"]) {
        events.push({ seq: ++seq, type, turn_id: "t-live" });
    }
    events.push({ seq: ++seq, type: "tool:end", turn_id: "t-gone" });
    for (let index = 0; index < 600; index++) {
        events.push({ seq: ++seq, type: "request:start", turn_id: "t-live" });
    }

    const kept = retention.trimEvents(events, 500, new Set(["t-live"]));

    assert.equal(kept.length, 500);
    assert.deepEqual(kept.slice(0, 4).map(event => event.type), ["agent:iteration", "tool:start", "tool:end", "run:snapshot"]);
    assert.ok(!kept.some(event => event.turn_id === "t-gone"), "a turn no longer shown is trimmed first");
    assert.equal(kept.at(-1).seq, seq, "the newest events stay");

    /* below the slack nothing is rescanned */
    assert.equal(retention.trimEvents(events.slice(0, 540), 500, new Set()).length, 540);
});


test("the browser trims by the same rule", async () => {

    const browser = await import(pathToFileURL(path.join(REPO, "web", "public", "app", "event-retention.js")).href);

    assert.deepEqual([...browser.RETAINED_TYPES].sort(), [...retention.RETAINED_TYPES].sort());

    const events = [{ seq: 1, type: "tool:end", turn_id: "t1" }];
    for (let index = 2; index < 700; index++) events.push({ seq: index, type: "request:start", turn_id: "t1" });
    const kept = browser.trimEvents(events, 500, [{ role: "user", turn_id: "t1" }]);
    assert.equal(kept.length, 500);
    assert.equal(kept[0].type, "tool:end");

    /* the cap is the server's MAX_CONSOLE_EVENTS */
    assert.equal(browser.eventCap({ settings: [{ key: "MAX_CONSOLE_EVENTS", value: 800 }] }, 500), 800);
    assert.equal(browser.eventCap({ settings: null }, 500), 500);

    const store = fs.readFileSync(path.join(REPO, "web", "public", "app", "store.js"), "utf8");
    const definition = require(path.join(REPO, "agent", "config", "settings-definitions", "04.js"))
        .find(item => item.key === "MAX_CONSOLE_EVENTS");
    assert.match(store, new RegExp(`events: ${definition.default},`), "the browser's fallback is the server default");
});


test("resume ids name the boot, the sequence and the configuration", () => {

    const id = retention.streamId(42, "abc123");
    assert.deepEqual(retention.parseSince(id), { seq: 42, config: "abc123" });
    assert.equal(retention.parseSince("ffffffff.42.abc123".replace(/^[0-9a-f]+/, retention.BOOT === "ffffffff" ? "eeeeeeee" : "ffffffff")), null,
        "an id from an earlier server is not resumed");
    assert.equal(retention.parseSince("junk"), null);

    const snap = { settings: [{ key: "A" }], agents: [], tool_groups: {}, events: [{ seq: 5 }, { seq: 6 }, { seq: 7 }] };
    const tag = retention.configTag(snap);

    assert.equal(retention.resumeSnapshot(snap, { seq: 3, config: tag }).events_since, undefined,
        "an event already dropped: full snapshot");
    const delta = retention.resumeSnapshot(snap, { seq: 6, config: tag });
    assert.deepEqual(delta.events.map(event => event.seq), [7]);
    assert.equal(delta.settings, undefined);
    assert.equal(delta.config_unchanged, true);
    assert.ok(retention.resumeSnapshot(snap, { seq: 6, config: "other" }).settings, "a changed configuration is sent");
});


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;
    process.env.AGENT_API_KEY = "stub";

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { "content-type": "application/json", authorization: `Bearer ${web.token}` };

    /* the first message of a stream: its id and its snapshot */
    const open = async (query = "", extra = {}) => {
        const controller = new AbortController();
        const response = await fetch(`${base}/api/events${query}`, { headers: { ...headers, ...extra }, signal: controller.signal });
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            for await (const chunk of response.body) {
                buffer += decoder.decode(chunk, { stream: true });
                const end = buffer.indexOf("\n\n");
                if (end !== -1) {
                    const block = buffer.slice(0, end);
                    const id = (block.split("\n").find(line => line.startsWith("id: ")) || "").slice(4);
                    const data = block.split("\n").find(line => line.startsWith("data: ")).slice(6);
                    return { id, bytes: Buffer.byteLength(block), snapshot: JSON.parse(data).snapshot };
                }
            }
        } finally {
            controller.abort();
        }
        throw new Error("no snapshot");
    };

    const waitIdle = async () => {
        const deadline = Date.now() + 20000;
        await new Promise(done => setTimeout(done, 100));
        while (Date.now() < deadline) {
            const state = await (await fetch(`${base}/api/state`, { headers })).json();
            if (state.status !== "running") return state;
            await new Promise(done => setTimeout(done, 80));
        }
        throw new Error("the run did not finish");
    };

    test("600 events and a reconnect keep the turn's steps and its changes", async () => {

        const started = await fetch(`${base}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ task: "write a note" }) });
        assert.ok(started.status < 300, `run started (${started.status})`);
        await waitIdle();

        const first = await open();
        const turn = first.snapshot.messages.find(message => message.role === "user").turn_id;
        assert.ok(turn, "the turn has an id");

        for (let index = 0; index < 600; index++) {
            runtime.events.emit("request:start", { turn_id: `filler-${index % 7}`, run_id: null, scope: null, iteration: null });
        }

        const after = await open();
        const own = after.snapshot.events.filter(event => event.turn_id === turn);
        assert.ok(after.snapshot.events.length <= 550, `the buffer is capped (${after.snapshot.events.length})`);
        assert.ok(own.some(event => event.type === "tool:end" && event.name === "fs_write"), "the turn's step is kept");
        assert.ok(own.some(event => event.type === "run:snapshot"), "the turn's changes (run:snapshot) are kept");
        assert.match(after.id, /^[0-9a-f]+\.\d+\.[0-9a-f]+$/, "the snapshot names its resume point");

        /* reconnecting with nothing new: no events, no configuration */
        const resumed = await open(`?since=${encodeURIComponent(after.id)}`);
        assert.equal(resumed.snapshot.events.length, 0);
        assert.equal(resumed.snapshot.settings, undefined);
        assert.ok(resumed.bytes < 10 * 1024, `a resume with nothing new is small (${resumed.bytes} bytes)`);
        assert.ok(after.bytes > resumed.bytes * 3);

        /* the browser's own retry (Last-Event-ID) resumes the same way */
        runtime.events.emit("request:start", { turn_id: "filler-x", run_id: null, scope: null, iteration: null });
        const retried = await open("", { "last-event-id": after.id });
        assert.equal(retried.snapshot.events.length, 1);
        assert.equal(retried.snapshot.events_since, retention.parseSince(after.id).seq);

        /* an id from another server start gets everything */
        const stale = await open("?since=00000000.1.-");
        assert.ok(stale.snapshot.settings);
        assert.equal(stale.snapshot.events_since, undefined);
    });

    test("plan U4: two clients with two streams each still get API answers", async () => {

        const controllers = [];
        const streams = [];
        for (let index = 0; index < 4; index++) {
            const controller = new AbortController();
            controllers.push(controller);
            streams.push(fetch(`${base}/api/events`, { headers, signal: controller.signal }));
        }
        const opened = await Promise.all(streams);
        assert.ok(opened.every(response => response.status === 200));

        try {
            const started = Date.now();
            const answers = await Promise.all([1, 2, 3, 4].map(() => fetch(`${base}/api/state`, { headers })));
            assert.ok(answers.every(response => response.status === 200));
            await Promise.all(answers.map(response => response.json()));
            assert.ok(Date.now() - started < 5000, "the API answers while the streams are open");
        } finally {
            controllers.forEach(controller => controller.abort());
        }
    });

    test("S2-4 / B4: a rate-limited client is told when to come back (Retry-After)", async () => {

        const limited = createServer(runtime, { apiRateLimit: 2 });
        const at = await limited.listen(0, "127.0.0.1");
        try {
            const ask = () => fetch(`http://127.0.0.1:${at.port}/api/health`, { headers: { authorization: `Bearer ${limited.token}` } });
            assert.equal((await ask()).status, 200);
            assert.equal((await ask()).status, 200);
            const refused = await ask();
            assert.equal(refused.status, 429);
            const seconds = Number(refused.headers.get("retry-after"));
            assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, `Retry-After is the rest of the window (${seconds}s)`);
            assert.equal((await refused.json()).retry_after_s, seconds);
        } finally {
            await limited.close?.();
        }
    });

    let failed = 0;
    try {
        for (const { name, fn } of tests) {
            try {
                await fn();
                console.log(`ok - ${name}`);
            } catch (error) {
                failed++;
                console.log(`not ok - ${name}`);
                console.log(error);
            }
        }
    } finally {
        await web.close?.();
        model.closeAllConnections?.();
        model.close();
        await removeTempDirs(runtime, WORKSPACE, DATA_HOME);
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
