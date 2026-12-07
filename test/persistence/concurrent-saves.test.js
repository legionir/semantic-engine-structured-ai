"use strict";

/*
|--------------------------------------------------------------------------
| Concurrent saves (plan D1)
|--------------------------------------------------------------------------
|
| 160 saves at once on each store that writes asynchronously end with a
| valid JSON file and no failure; every temp name is unique (pid + random)
| and no store builds its own `.${process.pid}.tmp` name any more.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "concurrent-saves-"));
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.WORKSPACE_ROOT = DATA_HOME;
process.env.AGENT_VERBOSE = "0";

const REPO = path.resolve(__dirname, "..", "..");
const AtomicFile = require(path.join(REPO, "agent", "persistence", "AtomicFile.js"));
const WidgetStore = require(path.join(REPO, "agent", "dashboard", "WidgetStore.js"));
const DirectChat = require(path.join(REPO, "agent", "dashboard", "DirectChat.js"));

const COUNT = 160;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const leftovers = dir => fs.readdirSync(dir).filter(name => name.includes(".tmp"));


test("AtomicFile: 160 writes at once to one file, in order, the last one wins", async () => {

    const file = path.join(DATA_HOME, "atomic", "doc.json");
    await Promise.all(Array.from({ length: COUNT }, (_, index) =>
        AtomicFile.writeFileAsync(file, JSON.stringify({ index, padding: "x".repeat(index * 50) }))));

    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).index, COUNT - 1);
    assert.deepEqual(leftovers(path.dirname(file)), []);
});


test("AtomicFile: a private file keeps mode 0600 and sync writes never share a temp name", () => {

    const file = path.join(DATA_HOME, "atomic", "secret.json");
    AtomicFile.writeFile(file, "{}", { mode: 0o600 });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    const names = new Set();
    const open = fs.openSync;
    fs.openSync = (target, ...rest) => {
        names.add(String(target));
        return open(target, ...rest);
    };
    try {
        for (let index = 0; index < 20; index++) AtomicFile.writeFile(file, "{}");
    } finally {
        fs.openSync = open;
    }
    assert.equal(names.size, 20);
});


test("WidgetStore: 160 saves of one widget at once", async () => {

    const results = await Promise.allSettled(Array.from({ length: COUNT }, (_, index) =>
        WidgetStore.save({ id: "race", title: `Race ${index}`, text: "note" }, { dataHome: DATA_HOME })));

    const rejected = results.filter(item => item.status === "rejected").map(item => `${item.reason.code || ""} ${item.reason.message}`);
    assert.equal(rejected.length, 0, `${rejected.length} saves failed: ${JSON.stringify([...new Set(rejected)].slice(0, 3))}`);
    const dir = WidgetStore.dashboardDir(DATA_HOME);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "race.json"), "utf8"));
    assert.match(saved.title, /^Race \d+$/, "one complete save, never a mix");
    assert.deepEqual(leftovers(dir), [], `temp files left: ${JSON.stringify(leftovers(dir).slice(0, 3))}`);
});


test("a rename blocked by an open handle is retried on Windows only", () => {

    const { renameRetryable } = AtomicFile._internal;
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    try {
        Object.defineProperty(process, "platform", { value: "win32" });
        assert.equal(renameRetryable({ code: "EPERM" }, 0), true);
        assert.equal(renameRetryable({ code: "EBUSY" }, 11), true);
        assert.equal(renameRetryable({ code: "EPERM" }, 12), false, "it gives up after a few seconds");
        assert.equal(renameRetryable({ code: "ENOENT" }, 0), false);
        Object.defineProperty(process, "platform", { value: "linux" });
        assert.equal(renameRetryable({ code: "EPERM" }, 0), false);
    } finally {
        Object.defineProperty(process, "platform", platform);
    }
});


test("DirectChat: 160 chats created at once are each valid JSON", async () => {

    const results = await Promise.allSettled(Array.from({ length: COUNT }, () => DirectChat.create({ dataHome: DATA_HOME })));

    const rejected = results.filter(item => item.status === "rejected").map(item => `${item.reason.code || ""} ${item.reason.message}`);
    assert.equal(rejected.length, 0, `${rejected.length} saves failed: ${JSON.stringify([...new Set(rejected)].slice(0, 3))}`);
    const listed = await DirectChat.list({ dataHome: DATA_HOME });
    assert.equal(listed.length, COUNT);
});


test("DirectChat: a pin set while the model answers survives send() (review #11)", async () => {

    const chat = await DirectChat.create({ dataHome: path.join(DATA_HOME, "pin-race") });
    const dataHome = path.join(DATA_HOME, "pin-race");
    let answer;
    let asked;
    const modelAsked = new Promise(resolve => { asked = resolve; });

    const sending = DirectChat.send(chat.id, { content: "hello" }, {
        dataHome,
        settings: { get: () => undefined },
        callAI: () => {
            asked();
            return new Promise(resolve => { answer = resolve; });
        }
    });

    /* the pin lands while send() holds its stale copy and waits */
    await modelAsked;
    const pinned = await DirectChat.setPinned(chat.id, true, { dataHome });
    assert.equal(pinned.pinned, true);

    answer({ choices: [{ message: { content: "hi there" } }] });
    const sent = await sending;

    assert.equal(sent.pinned, true, "send() returned the pin");
    const stored = await DirectChat.get(chat.id, { dataHome });
    assert.equal(stored.pinned, true, "the stored chat kept the pin");
    assert.deepEqual(stored.messages.map(message => message.role), ["user", "assistant"]);
});


test("no store builds its own pid-only temp name", () => {

    const offenders = [];
    const walk = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== "node_modules" && entry.name !== "vendor") walk(full);
            } else if (entry.name.endsWith(".js") && !full.endsWith(path.join("persistence", "AtomicFile.js"))) {
                const text = fs.readFileSync(full, "utf8");
                if (/\.\$\{process\.pid\}(\.\$\{[^}]+\})?\.tmp/.test(text)) offenders.push(path.relative(REPO, full));
            }
        }
    };
    for (const root of ["agent", "web", "bin"]) walk(path.join(REPO, root));
    assert.deepEqual(offenders, []);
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
    fs.rmSync(DATA_HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
