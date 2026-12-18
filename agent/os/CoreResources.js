"use strict";

const { getHeapStatistics } = require("node:v8");
const natural = value => Number.isSafeInteger(value) && value >= 0;

function heapBudget(usedBytes, limitBytes) {
    if (!natural(usedBytes) || !natural(limitBytes) || limitBytes === 0) throw new Error("Core heap measurement unavailable");
    const ratio = usedBytes / limitBytes;
    return { usedBytes, limitBytes, percentOfLimit: Math.min(100, Math.floor(ratio * 100)),
        level: ratio >= 0.90 ? "high" : ratio >= 0.75 ? "watch" : "below-watch" };
}

function sampleCoreResources() {
    const { used_heap_size: usedBytes, heap_size_limit: limitBytes } = getHeapStatistics();
    const rssBytes = process.memoryUsage.rss();
    const { user: userMicros, system: systemMicros } = process.cpuUsage();
    const uptimeSeconds = Math.floor(process.uptime());
    if (![rssBytes, userMicros, systemMicros, uptimeSeconds].every(natural) || rssBytes === 0) {
        throw new Error("Core process measurement unavailable");
    }
    return { schemaVersion: 1, measuredProcess: "core-web", sampledAt: Date.now(), rssBytes,
        uptimeSeconds, heap: heapBudget(usedBytes, limitBytes), cpu: { userMicros, systemMicros } };
}

module.exports = { heapBudget, sampleCoreResources };
