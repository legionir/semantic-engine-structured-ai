"use strict";

/*
|--------------------------------------------------------------------------
| Retention (plan D3)
|--------------------------------------------------------------------------
|
| With a fake clock: event store and journal days older than their limits,
| uploads older than a day and snapshots past RUN_SNAPSHOT_MAX are removed;
| everything newer stays. 0 keeps everything.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "retention-"));
process.env.STRUCTURED_AI_DATA_HOME = path.join(HOME, "home");
process.env.RUN_SNAPSHOTS = "true";

const REPO = path.resolve(__dirname, "..", "..");
const settings = require(path.join(REPO, "agent", "config"));
const Retention = require(path.join(REPO, "agent", "persistence", "Retention.js"));
const RunSnapshots = require(path.join(REPO, "agent", "runtime", "RunSnapshots.js"));

const NOW = Date.parse("2026-11-25T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const day = offset => new Date(NOW - offset * DAY).toISOString().slice(0, 10);


function layout() {

    const dataRoot = fs.mkdtempSync(path.join(HOME, "data-"));
    const workspaceRoot = fs.mkdtempSync(path.join(HOME, "ws-"));
    const store = path.join(dataRoot, "eventstore");
    const journal = path.join(dataRoot, "journal");
    fs.mkdirSync(store, { recursive: true });
    for (const offset of [0, 1, 29, 30, 31, 400]) {
        fs.writeFileSync(path.join(store, `${day(offset)}.jsonl`), "{}\n");
        fs.mkdirSync(path.join(journal, day(offset)), { recursive: true });
        fs.writeFileSync(path.join(journal, day(offset), "main_agent.jsonl"), "{}\n");
    }
    fs.writeFileSync(path.join(store, "notes.txt"), "not a day file");
    return { dataRoot, workspaceRoot, store, journal };
}


test("event store and journal days older than 30 days go, newer ones stay", async () => {

    const { dataRoot, workspaceRoot, store, journal } = layout();
    const report = await Retention.sweepProject({ dataRoot, workspaceRoot }, { now: NOW });

    assert.deepEqual(report.eventstore.sort(), [`${day(400)}.jsonl`, `${day(31)}.jsonl`].sort());
    assert.deepEqual(report.journal.sort(), [day(400), day(31)].sort());
    assert.deepEqual(fs.readdirSync(store).sort(), [`${day(0)}.jsonl`, `${day(1)}.jsonl`, `${day(29)}.jsonl`, `${day(30)}.jsonl`, "notes.txt"].sort());
    assert.deepEqual(fs.readdirSync(journal).sort(), [day(0), day(1), day(29), day(30)].sort());
});


test("the limits are settings; 0 keeps everything", async () => {

    const { dataRoot, store, journal } = layout();
    settings.set("EVENTSTORE_RETENTION_DAYS", 0);
    settings.set("JOURNAL_RETENTION_DAYS", 1);
    try {
        await Retention.sweepProject({ dataRoot }, { now: NOW });
    } finally {
        settings.set("EVENTSTORE_RETENTION_DAYS", 30);
        settings.set("JOURNAL_RETENTION_DAYS", 30);
    }
    assert.equal(fs.readdirSync(store).length, 7);
    assert.deepEqual(fs.readdirSync(journal).sort(), [day(0), day(1)].sort());
});


test("uploads older than 24 hours go; newer ones and .gitignore stay", async () => {

    const { workspaceRoot } = layout();
    const uploads = path.join(workspaceRoot, "upload_tmp");
    fs.mkdirSync(uploads);
    for (const [name, ageHours] of [["old.png", 25], ["fresh.png", 23], [".gitignore", 1000]]) {
        const file = path.join(uploads, name);
        fs.writeFileSync(file, "x");
        const at = new Date(NOW - ageHours * 60 * 60 * 1000);
        fs.utimesSync(file, at, at);
    }
    const report = await Retention.sweepProject({ workspaceRoot }, { now: NOW });
    assert.deepEqual(report.uploads, ["old.png"]);
    assert.deepEqual(fs.readdirSync(uploads).sort(), [".gitignore", "fresh.png"]);
});


test("run snapshots beyond RUN_SNAPSHOT_MAX are dropped, the newest kept", async () => {

    const workspaceRoot = fs.mkdtempSync(path.join(HOME, "git-"));
    const git = args => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd: workspaceRoot, stdio: "ignore" });
    git(["init", "-q"]);
    fs.writeFileSync(path.join(workspaceRoot, "a.txt"), "a\n");
    git(["add", "-A"]);
    git(["commit", "-qm", "init"]);
    for (let index = 1; index <= 4; index++) {
        fs.writeFileSync(path.join(workspaceRoot, "a.txt"), `${index}\n`);
        await RunSnapshots.capture(workspaceRoot, `run-${index}`, "before");
        await new Promise(resolve => setTimeout(resolve, 1100)); /* creatordate has second precision */
    }
    settings.set("RUN_SNAPSHOT_MAX", 2);
    try {
        const removed = await Retention.pruneSnapshots(workspaceRoot);
        assert.deepEqual(removed.sort(), ["run-1", "run-2"]);
    } finally {
        settings.set("RUN_SNAPSHOT_MAX", 50);
    }
    assert.deepEqual((await RunSnapshots.list(workspaceRoot)).map(run => run.run_id).sort(), ["run-3", "run-4"]);
});


test("start() sweeps at once and then on its interval, reading the clock each time", async () => {

    const { dataRoot, store } = layout();
    let now = NOW;
    const sweep = Retention.start(() => [{ dataRoot }], { intervalMs: 50, clock: { now: () => now } });
    try {
        await sweep.done;
        assert.equal(fs.readdirSync(store).length, 5, "two old days removed at start");
        now = NOW + 10 * DAY;
        await new Promise(resolve => setTimeout(resolve, 120));
        assert.deepEqual(fs.readdirSync(store).sort(), [`${day(0)}.jsonl`, `${day(1)}.jsonl`, "notes.txt"].sort(), "ten days later the cutoff moved");
    } finally {
        sweep.stop();
    }
});


test("direct chats past DIRECT_CHAT_MAX: the least recently used go, new ones stay", async () => {

    const DirectChat = require(path.join(REPO, "agent", "dashboard", "DirectChat.js"));
    const dataHome = path.join(HOME, "chats-home");
    const dir = DirectChat.chatsDir(dataHome);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 4; i++) {
        const stamp = new Date(NOW - (10 - i) * DAY).toISOString();
        fs.writeFileSync(path.join(dir, `chat-old00${i}.json`), JSON.stringify({ id: `chat-old00${i}`, title: `old ${i}`, created_at: stamp, updated_at: stamp, messages: [] }));
    }
    settings.set("DIRECT_CHAT_MAX", 3);
    try {
        const fresh = await DirectChat.create({ dataHome });
        const kept = (await DirectChat.list({ dataHome })).map(chat => chat.id);
        assert.deepEqual(kept, [fresh.id, "chat-old003", "chat-old002"], "the two oldest were removed");
        settings.set("DIRECT_CHAT_MAX", 0);
        await DirectChat.create({ dataHome });
        assert.equal((await DirectChat.list({ dataHome })).length, 4, "0 keeps them all");
    } finally {
        settings.set("DIRECT_CHAT_MAX", 200);
    }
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
    fs.rmSync(HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
