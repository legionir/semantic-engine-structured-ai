"use strict";

/*
|--------------------------------------------------------------------------
| Session file size and crash safety (plan D4)
|--------------------------------------------------------------------------
|
| A typical session (tool calls with structured arguments and results) is
| at least 30% smaller on disk than the indented form it used to have, and
| a process SIGKILLed between mid-turn saves (no fsync) leaves a complete
| session holding everything saved before the kill.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "session-size-"));
process.env.SESSIONS_ENABLED = "1";
process.env.WORKSPACE_ROOT = ROOT;
process.env.AGENT_VERBOSE = "0";

const REPO = path.resolve(__dirname, "..", "..");
const SESSION_MODULE = path.join(REPO, "agent", "persistence", "SessionRepository.js");
const sessions = require(SESSION_MODULE);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


/* 12 turns of a coding session: tool calls, their results, the answers */
function typicalSession() {

    const session = { ...sessions.emptySession(), history: [] };
    for (let turn = 0; turn < 12; turn++) {
        session.messages.push({ role: "user", at: 1700000000000 + turn, content: `turn ${turn}: fix the failing test in src/module${turn}.js` });
        session.history.push({ role: "user", content: `turn ${turn}: fix the failing test` });
        for (let step = 0; step < 4; step++) {
            const id = `call-${turn}-${step}`;
            session.history.push({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "fs_read", arguments: JSON.stringify({ path: `src/module${turn}.js`, start: 1, end: 80 }) } }] });
            session.history.push({ role: "tool", tool_call_id: id, content: JSON.stringify({ success: true, data: { path: `src/module${turn}.js`, lines: 80, truncated: false } }) });
            session.calls.push({ id, name: "fs_read", status: "done", args: { path: `src/module${turn}.js`, start: 1, end: 80 }, result: { success: true, data: { lines: 80, bytes: 2400, truncated: false } }, started_at: 1700000000000, ended_at: 1700000000100 });
        }
        session.messages.push({ role: "assistant", at: 1700000000500 + turn, model: "stub-model", content: `Fixed module${turn}: the off-by-one in the loop bound.` });
    }
    return session;
}


test("the compact file is at least 30% smaller than the indented one", () => {

    const saved = sessions.saveSession(typicalSession(), ROOT);
    const file = sessions.sessionPath(saved.id, ROOT);
    const compact = fs.statSync(file).size;
    const indented = Buffer.byteLength(`${JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8")), null, 2)}\n`);
    const saving = 1 - compact / indented;

    console.log(`       compact ${compact} B, indented ${indented} B: ${(saving * 100).toFixed(1)}% smaller`);
    assert.ok(saving >= 0.3, `only ${(saving * 100).toFixed(1)}% smaller`);
    assert.deepEqual(sessions.loadSession(saved.id, ROOT).calls, saved.calls, "nothing lost");
});


test("a mid-turn save skips the fsync; the end-of-turn save keeps it", () => {

    const calls = [];
    const original = fs.fsyncSync;
    fs.fsyncSync = descriptor => { calls.push(descriptor); return original(descriptor); };
    try {
        const session = typicalSession();
        sessions.saveSession(session, ROOT, { durable: false });
        assert.equal(calls.length, 0);
        sessions.saveSession(session, ROOT);
        assert.ok(calls.length >= 1);
    } finally {
        fs.fsyncSync = original;
    }
});


test("SIGKILL between mid-turn saves leaves a complete session with every save before it", async () => {

    const script = `
        process.env.SESSIONS_ENABLED = "1";
        const sessions = require(${JSON.stringify(SESSION_MODULE)});
        const session = sessions.emptySession("killed-session");
        for (let index = 0; index < 200; index++) {
            session.messages.push({ role: "user", content: "message " + index + " " + "x".repeat(500) });
            sessions.saveSession(session, ${JSON.stringify(ROOT)}, { durable: false });
            if (index === 120) process.stdout.write("saved 120\\n");
        }
        setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env } });
    await new Promise(resolve => child.stdout.on("data", chunk => { if (String(chunk).includes("saved 120")) resolve(); }));
    child.kill("SIGKILL");
    await new Promise(resolve => child.on("exit", resolve));

    const loaded = sessions.loadSession("killed-session", ROOT);
    assert.ok(loaded, "the session file is readable");
    assert.ok(loaded.messages.length >= 121, `${loaded.messages.length} messages`);
    loaded.messages.forEach((message, index) => assert.ok(message.content.startsWith(`message ${index} `)));
    assert.deepEqual(fs.readdirSync(sessions.sessionsDirectory(ROOT)).filter(name => name.includes(".tmp")).length <= 1, true);
});


(async () => {
    let failed = 0;
    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }
    fs.rmSync(ROOT, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
