"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cgroupDirectories, budget, counters, changes } = require("../../ci/agent-os-resource-evidence");

const root = "/sys/fs/cgroup";
const parent = root + "/user.slice";
const leaf = parent + "/fixture.scope";
const sample = {
    [root]: { "cpu.max": "max 100000", "memory.max": "max", "pids.max": "max" },
    [parent]: { "cpu.max": "50000 100000", "memory.max": "1073741824", "pids.max": "max" },
    [leaf]: { "cpu.max": "60000 200000", "memory.max": "2147483648", "pids.max": "64", "cpu.stat": "usage_usec 10\nnr_throttled 1\n",
        "memory.events": "high 0\nmax 0\noom 0\noom_kill 0\n", "pids.events": "max 0\n" }
};
const read = (directory, file) => sample[directory][file];

test("reference evidence rejects non-unified and unsafe paths, then takes visible ancestor limits", () => {
    assert.deepEqual(cgroupDirectories("0::/user.slice/fixture.scope\n"), [root, parent, leaf]);
    for (const bad of ["0::/user.slice/../outside", "0::/foo//bar", "0::/foo\\bar", "1:memory:/a", "0::/a\n1:name=systemd:/b"]) {
        assert.throws(() => cgroupDirectories(bad));
    }
    assert.deepEqual(budget([root, parent, leaf], read), { cpu: { quotaMicros: 60000, periodMicros: 200000 }, memoryBytes: 1073741824, processSlots: 64 });
    assert.deepEqual(budget([root], read), { cpu: null, memoryBytes: null, processSlots: null });
    assert.throws(() => budget([leaf], () => "100 0"));
});

test("resource deltas do not claim zero when a counter is unavailable or reset", () => {
    const before = counters(leaf, read);
    const after = structuredClone(before);
    after["cpu.stat"].usage_usec += 119;
    after["memory.events"].high = 4;
    assert.deepEqual(changes(before, after), { "cpu.stat": { usage_usec: 119, nr_throttled: 0, throttled_usec: null },
        "memory.events": { high: 4, max: 0, oom: 0, oom_kill: 0 }, "pids.events": { max: 0 } });
    after["cpu.stat"].usage_usec = 8;
    assert.throws(() => changes(before, after), /reset/);
});
