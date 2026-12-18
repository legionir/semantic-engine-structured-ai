"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { observeWorker, readWorkerObservation } = require("../../agent/os/WorkerObservation");
const docs = "worker-observation.json";
const unavailable = { state: "unavailable", lastCheckedAt: null };

function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worker-observation-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, file: path.join(root, docs) };
}

test("worker observation is bounded and throttled, with fresh, stale and future timestamp behavior", async t => {
    const { root, file } = setup(t);
    let wall = 500, cadence = 0;
    const publish = observeWorker(root, { wall: () => wall, monotonic: () => cadence });
    assert.deepEqual(await readWorkerObservation(root, 0), { state: "not-reported", lastCheckedAt: null });
    publish();
    assert.deepEqual(await readWorkerObservation(root, 45_500), { state: "recent", lastCheckedAt: 500 });
    assert.deepEqual(await readWorkerObservation(root, 45_501), { state: "stale", lastCheckedAt: 500 });
    assert.deepEqual(await readWorkerObservation(root, 499), unavailable);
    cadence += 14_999; wall += cadence;
    publish();
    assert.equal((await readWorkerObservation(root, wall)).lastCheckedAt, 500);
    cadence++; wall++;
    publish();
    assert.deepEqual(await readWorkerObservation(root, wall), { state: "recent", lastCheckedAt: wall });
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(stored, { schemaVersion: 1, lastCheckedAt: wall });
    assert.deepEqual(fs.readdirSync(root), [docs]);
});

test("invalid records never become health and refusal to observe does not modify an interrupted store", async t => {
    const { root, file } = setup(t);
    const marker = path.join(root, ".restore-in-progress");
    fs.writeFileSync(marker, "synthetic restore marker");
    let elapsed = 0, warnings = 0;
    const publish = observeWorker(root, { monotonic: () => elapsed, onError: () => { warnings++; }, wall: () => 1 });
    publish(); elapsed += 15_000; publish();
    assert.equal(warnings, 1);
    assert.deepEqual(fs.readdirSync(root), [".restore-in-progress"]);
    fs.unlinkSync(marker);
    elapsed += 15_000; publish();
    assert.deepEqual(await readWorkerObservation(root, 10), { state: "recent", lastCheckedAt: 1 });
    for (const bad of ["{truncated", '{"schemaVersion":2,"lastCheckedAt":1}', '{"schemaVersion":1,"lastCheckedAt":1,"pid":17}', " ".repeat(257)]) {
        fs.writeFileSync(file, bad, { mode: 0o600 });
        assert.deepEqual(await readWorkerObservation(root, 10), unavailable);
    }
    if (process.platform !== "win32") {
        fs.writeFileSync(file, '{"schemaVersion":1,"lastCheckedAt":1}');
        fs.chmodSync(file, 0o644);
        assert.deepEqual(await readWorkerObservation(root, 10), unavailable);
        fs.renameSync(file, file + ".fixture");
        fs.symlinkSync(file + ".fixture", file);
        assert.deepEqual(await readWorkerObservation(root, 10), unavailable);
    }
});


test("only the reporting daemon's historical slots survive in a bounded version-two record", async t => {
    const { root, file } = setup(t);
    let now = 500;
    const publish = observeWorker(root, { wall: () => now, monotonic: () => now });
    const slots = { configured: 4, inUse: 2, peakObserved: 3 };
    publish(slots);
    assert.deepEqual(await readWorkerObservation(root, 1600), { state: "recent", lastCheckedAt: 500, slots });
    assert.deepEqual(await readWorkerObservation(root, 45_501), { state: "stale", lastCheckedAt: 500, slots });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 2, lastCheckedAt: 500, slots });
    now += 15_000;
    observeWorker(root, { wall: () => now })({ configured: 1, inUse: 0, peakObserved: 0 });
    assert.deepEqual((await readWorkerObservation(root, now)).slots, { configured: 1, inUse: 0, peakObserved: 0 });
    for (const invalid of [{ ...slots, inUse: 4 }, { ...slots, configured: 2 }, { ...slots, peakObserved: -1 }, { ...slots, pid: 17 }]) {
        fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, lastCheckedAt: now, slots: invalid }));
        assert.deepEqual(await readWorkerObservation(root, now), unavailable);
    }
});
