"use strict";

// Boot only the real Core HTTP implementation. This test child never registers
// an Agent run, contacts a model, or reads the caller's home/configuration.
const runtime = require("../../agent/agent");
const { createServer } = require("../../web/server");

async function main() {
    const core = createServer(runtime, { token: process.env.AGENT_CONSOLE_TOKEN });
    let stopping = false;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        core.close().then(() => process.exit(0), error => {
            console.error(error.code || "CORE_CLOSE_FAILED");
            process.exit(1);
        });
    };
    process.once("disconnect", stop);
    const address = await core.listen(0, "127.0.0.1");
    process.on("message", command => {
        if (command === "stop") return stop();
        if (command !== "sample" || stopping || !process.connected) return;
        const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
        process.send({ cpuMicros: userCPUTime + systemCPUTime, rssBytes: process.memoryUsage.rss(), peakRssBytes: maxRSS * 1024 });
    });
    if (process.connected) process.send({ port: address.port });
}

if (require.main === module && process.connected) main().catch(error => {
    console.error(error.code || "CORE_BENCHMARK_FAILED");
    process.exit(1);
});
