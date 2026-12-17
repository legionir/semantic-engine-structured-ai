"use strict";

/*
|--------------------------------------------------------------------------
| Rewind with file restore (roadmap P5-05)
|--------------------------------------------------------------------------
|
|   deleting a sent message with restore_files puts back every file the
|   removed turns changed (newest run first), then cuts the conversation
|   a file changed again since a run stops the restore with the list and
|   the conversation is left as it was; force overwrites it
|   restore_files needs the admin token; without it nothing is touched
|   an edit with restore_files restores, then runs the new words
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { removeTempDirs } = require("../helpers/cleanup");

const temp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const read = file => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const WORKSPACE = temp("rewind-files-ws-");
const DATA_HOME = temp("rewind-files-data-");

Object.assign(process.env, {
    WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0",
    MAX_EMPTY_FINAL_NUDGES: "0", ENDPOINT_MAIN_MODEL: "test-model", AGENT_APPROVAL: "auto", PROCESS_SANDBOX_MODE: "test",
    RUN_SNAPSHOTS: "true", MAX_PLAN_CONTINUATIONS: "0",
    AGENT_CONSOLE_TOKENS: JSON.stringify({ "operator-token-rewind-files": { allowedProjects: ["*"], permissions: ["project:read", "project:write"] } })
});

const REPO = path.resolve(__dirname, "..", "..");
const git = args => execFileSync("git", args, { cwd: WORKSPACE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

git(["init", "-q"]);
git(["config", "user.email", "test@example.com"]);
git(["config", "user.name", "test"]);
git(["config", "commit.gpgsign", "false"]);
fs.writeFileSync(path.join(WORKSPACE, "notes.txt"), "original\n");
git(["add", "-A"]);
git(["commit", "-qm", "init"]);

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


/* "write <file> <words>": one fs_write, then the answer */
const model = http.createServer((req, res) => {

    let raw = "";

    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {

        const messages = JSON.parse(raw || "{}").messages || [];
        let at = messages.length - 1;
        while (at >= 0 && !(messages[at].role === "user" && !String(messages[at].content).startsWith("{"))) at--;
        const task = at >= 0 ? String(messages[at].content) : "";
        const wrote = messages.slice(at + 1).some(message => message.role === "tool" || message.role === "assistant");
        const [, file, words] = /^write (\S+) (.*)$/.exec(task) || [];
        const envelope = { version: "1.0", delegations: null, data: null, error: null, tool_calls: null, response: null };
        const content = JSON.stringify(file && !wrote
            ? { ...envelope, action: "tool_call", tool_calls: [{ id: "w1", name: "fs_write", arguments: { path: file, content: `${words}\n` } }] }
            : { ...envelope, action: "final", response: { type: "text", content: `done: ${task}` } });

        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
    });
});


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;

    const api = async (method, url, body, token = web.token) => {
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
            await new Promise(done => setTimeout(done, 80));
        }
        throw new Error(`timed out waiting for ${label}`);
    };

    const state = async () => (await api("GET", "/api/state")).body;
    const userTexts = current => current.messages.filter(message => message.role === "user").map(message => message.content);
    const turnOf = (current, text) => current.messages.find(message => message.role === "user" && message.content === text).turn_id;

    const run = async task => {
        assert.equal((await api("POST", "/api/tasks", { task })).status, 202);
        return waitFor(async () => {
            const current = await state();
            const snapshotted = current.events.some(event => event.type === "run:snapshot" && event.phase === "after" && event.turn_id === turnOf(current, task));
            return current.status === "done" && userTexts(current).includes(task) && snapshotted ? current : null;
        }, task);
    };

    const notes = () => read(path.join(WORKSPACE, "notes.txt"));
    const extra = path.join(WORKSPACE, "extra.txt");

    try {

        await test("delete with restore_files puts back every file the removed turns changed", async () => {

            await run("write notes.txt first");
            await run("write notes.txt second");
            const current = await run("write extra.txt new");

            assert.equal(notes(), "second\n");
            assert.ok(fs.existsSync(extra));

            const removed = await api("POST", "/api/rewind", { turn_id: turnOf(current, "write notes.txt second"), restore_files: true });

            assert.equal(removed.status, 200, JSON.stringify(removed.body));
            assert.equal(removed.body.files.runs.length, 2, "both removed turns' runs were reverted");
            assert.equal(notes(), "first\n", "the file is as it was after the kept turn");
            assert.ok(!fs.existsSync(extra), "a file a removed turn created is gone");
            assert.deepStrictEqual(userTexts(await state()), ["write notes.txt first"]);
        });

        await test("a file changed again since stops the restore, the conversation stays; force overwrites", async () => {

            const current = await run("write notes.txt third");
            fs.writeFileSync(path.join(WORKSPACE, "notes.txt"), "edited by hand\n");

            const refused = await api("POST", "/api/rewind", { turn_id: turnOf(current, "write notes.txt third"), restore_files: true });

            assert.equal(refused.status, 409);
            assert.equal(refused.body.code, "SNAPSHOT_CONFLICT");
            assert.equal(refused.body.conflicts.length, 1);
            assert.equal(notes(), "edited by hand\n", "nothing was overwritten");
            assert.deepStrictEqual(userTexts(await state()), ["write notes.txt first", "write notes.txt third"], "the conversation is untouched");

            const forced = await api("POST", "/api/rewind", { turn_id: turnOf(current, "write notes.txt third"), restore_files: true, force: true });

            assert.equal(forced.status, 200, JSON.stringify(forced.body));
            assert.equal(notes(), "first\n");
        });

        await test("restore_files needs the admin token; without it nothing is touched", async () => {

            const current = await run("write notes.txt fourth");
            const token = "operator-token-rewind-files";
            const refused = await api("POST", "/api/rewind", { turn_id: turnOf(current, "write notes.txt fourth"), restore_files: true }, token);

            assert.equal(refused.status, 403, JSON.stringify(refused.body));
            assert.equal(notes(), "fourth\n");
            assert.ok(userTexts(await state()).includes("write notes.txt fourth"));
        });

        await test("an edit with restore_files restores the files, then runs the new words", async () => {

            const current = await state();
            const turn = turnOf(current, "write notes.txt fourth");
            const edited = await api("POST", "/api/rewind", { turn_id: turn, text: "write notes.txt fifth", restore_files: true });

            assert.equal(edited.status, 202, JSON.stringify(edited.body));
            assert.equal(edited.body.files.runs.length, 1);

            await waitFor(async () => (await state()).status === "done" && notes() === "fifth\n", "the edited message to run");
            assert.deepStrictEqual(userTexts(await state()), ["write notes.txt first", "write notes.txt fifth"]);
        });

        await test("a conflict in an older run prevents all writes during multi-run preflight", async () => {
            const older = "write notes.txt sixth";
            const newer = "write extra.txt independent";
            await run(older);
            const current = await run(newer);
            fs.writeFileSync(path.join(WORKSPACE, "notes.txt"), "preserve this later edit\n");
            const refused = await api("POST", "/api/rewind", { turn_id: turnOf(current, older), restore_files: true });
            assert.equal(refused.status, 409);
            assert.equal(refused.body.code, "SNAPSHOT_CONFLICT");
            assert.deepEqual(refused.body.restored_runs, []);
            assert.equal(refused.body.restore_incomplete, false);
            assert.equal(notes(), "preserve this later edit\n");
            assert.equal(read(extra), "independent\n", "the newer run was not reverted before the older conflict was seen");
            assert.ok(userTexts(await state()).includes(newer));
        });

    } finally {
        await web.close();
        await new Promise(resolve => model.close(resolve));
        removeTempDirs([WORKSPACE, DATA_HOME]);
    }

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} rewind file checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
