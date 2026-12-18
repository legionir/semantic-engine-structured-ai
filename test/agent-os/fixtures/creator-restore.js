"use strict";

// Fixed fixture for the same reviewed restore in separate Linux processes.
const { createPublicKey } = require("node:crypto");
const { creatorPortability } = require("../../../agent/os/CreatorPortability");
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { body += chunk; });
process.stdin.on("end", async () => {
    const { settings, key, now, assertion, artifact, review } = JSON.parse(body);
    const api = creatorPortability({ ...settings, publicKey: createPublicKey(key), now: () => now });
    try { process.stdout.write(JSON.stringify(await api.restoreDraft(assertion, Buffer.from(artifact, "base64"), review))); }
    catch (error) { process.stdout.write(JSON.stringify({ code: error.code })); }
});
