const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORKSPACE =
    fs.mkdtempSync(
        path.join(os.tmpdir(), "agent-eventstore-test-")
    );

process.env.WORKSPACE_ROOT = WORKSPACE;

const eventstore = require("../../agent/persistence/EventStoreRepository");
const events = require("../../agent/events");

const results = [];


async function test(name, fn) {

    try {

        await fn();

        results.push({ name, ok: true });

        console.log(`  ok   ${name}`);

    } catch (error) {

        results.push({ name, ok: false });

        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


async function main() {

    await test("append writes one line per event to a day file", async () => {

        eventstore.attach(events.bus);

        events.setContext({ run_id: "run-test", scope: "main_agent", iteration: 1 });

        const seen = [];
        const listen = e => seen.push(e);

        events.bus.on("event", listen);

        try {

            events.emit("agent:iteration", { agent: "main_agent" });
            events.emit("tool:start", { agent: "main_agent", id: "c1", name: "fs_read" });
            events.emit("tool:end", { agent: "main_agent", id: "c1", name: "fs_read", success: true });

        } finally {

            events.bus.off("event", listen);
            eventstore.detach(events.bus);
            await eventstore.flush();
            events.setContext({ run_id: null, scope: null, iteration: null });
        }

        const file = eventstore.fileFor();
        assert.equal(fs.existsSync(file), true, "day file exists");

        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
        assert.equal(lines.length, 3, "one line per event");

        const stored = lines.map(JSON.parse);

        /* correlation envelope is captured on every event */
        for (const e of stored) {
            assert.equal(e.run_id, "run-test");
        }
        assert.equal(stored[0].scope, "main_agent");
        assert.equal(stored[0].iteration, 1);
    });

    await test("query filters by run_id, scope and seq range", async () => {

        const at = Date.UTC(2026, 0, 1);
        const samples = [["run-q1", "a", 1], ["run-q1", "a", 2], ["run-q1", "b", 3],
            ["run-q1", "a", 4], ["run-q1", "a", 5], ["run-q2", "a", 3]];
        for (const [run_id, scope, seq] of samples) {
            assert.equal(await eventstore.appendQueued({ type: "fixture", at, run_id, scope, seq }), true);
        }
        const seqs = filter => eventstore.query({ date: new Date(at), ...filter }).map(event => event.seq);
        assert.deepEqual(seqs({ run_id: "run-q1" }), [1, 2, 3, 4, 5]);
        assert.deepEqual(seqs({ run_id: "run-q1", scope: "a" }), [1, 2, 4, 5]);
        assert.deepEqual(seqs({ run_id: "run-q1", seq_from: 2, seq_to: 4 }), [2, 3, 4]);
        assert.deepEqual(seqs({ run_ids: ["run-q1"], scope: "a", seq_from: 2, seq_to: 4 }), [2, 4]);
        assert.deepEqual(seqs({ run_ids: [] }), []);
    });

    await test("query can read a historical day, not just today", async () => {

        /* append with an explicit past timestamp so it lands in a
           day file other than today. */
        const yesterday =
            new Date(Date.now() - 24 * 60 * 60 * 1000);

        await eventstore.appendQueued({
            type: "agent:action",
            at: yesterday.getTime(),
            run_id: "run-old",
            turn_id: "turn-old",
            scope: "main_agent",
            iteration: 1,
            action: "tool_call"
        });
        await eventstore.flush();

        const byDate =
            eventstore.query({
                run_id: "run-old",
                date: yesterday.toISOString()
            });

        assert.ok(byDate.length >= 1, "historical day is queryable");

        const byRange =
            eventstore.query({
                run_id: "run-old",
                date_from: yesterday.toISOString(),
                date_to: new Date().toISOString()
            });

        assert.ok(byRange.length >= 1, "date range is queryable");
    });

    await test("EVENTSTORE_ENABLED=false stops appending", async () => {

        const settings = require("../../agent/config");

        settings.set("EVENTSTORE_ENABLED", false);

        const before =
            fs.existsSync(eventstore.fileFor())
                ? fs.readFileSync(eventstore.fileFor(), "utf8").split("\n").filter(Boolean).length
                : 0;

        assert.equal(await eventstore.appendQueued({ type: "agent:action", at: Date.now() }), false);

        const after =
            fs.existsSync(eventstore.fileFor())
                ? fs.readFileSync(eventstore.fileFor(), "utf8").split("\n").filter(Boolean).length
                : 0;

        assert.equal(after, before, "no event was written while disabled");

        settings.set("EVENTSTORE_ENABLED", true);
    });

    await test("queued append never throws and skips non-events", async () => {

        assert.equal(await eventstore.appendQueued(null), false);
        assert.equal(await eventstore.appendQueued({}), false);
        assert.equal(await eventstore.appendQueued({ type: "run:start" }), true);
    });

    /* ------------------------------------------------------------------ */
    console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed`);

    process.exit(results.every(r => r.ok) ? 0 : 1);
}

main();
