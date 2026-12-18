"use strict";

// Fixed two-phase fixture for competing reviewed restores in Linux processes.
const { createPublicKey } = require("node:crypto");
const { realpathSync } = require("node:fs");
const path = require("node:path");
const target = realpathSync(process.argv[2]);
const { creatorPortability } = require(path.join(target, "agent/os/CreatorPortability"));
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { body += chunk; });
process.stdin.on("end", async () => {
    const { settings, key, now, assertion, artifact } = JSON.parse(body);
    const api = creatorPortability({ ...settings, publicKey: createPublicKey(key), now: () => now });
    const bytes = Buffer.from(artifact, "base64");
    function done(result) {
        process.stdout.write(JSON.stringify(result));
        process.disconnect();
    }
    try {
        const preview = await api.previewRestore(assertion, bytes);
        process.once("message", async phase => {
            if (phase !== "commit") { done({ code: "BAD_FIXTURE_PHASE" }); return; }
            try { done(await api.restoreDraft(assertion, bytes, preview.reviewId)); }
            catch (error) { done({ code: error.code }); }
        });
        process.send("prepared");
    } catch (error) { done({ code: error.code }); }
});
