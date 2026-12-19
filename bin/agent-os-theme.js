#!/usr/bin/env node
"use strict";

const { build, check, inspected, previewFiles, writeTree, servePreview } = require("../agent/os/theme/Maker");
const { admit, disposition } = require("../agent/os/theme/Store");
const { load: loadEnv } = require("../agent/config/EnvFile");
const usage = "Usage: node bin/agent-os-theme.js build|check|preview PACKAGE, pack|render PACKAGE NEW_DIRECTORY, admit PACKAGE REVIEWED_DIGEST REVIEW_ID, or delist|withdraw DIGEST";

function main(args) {
    const [command, directory, output, review] = args;
    if (command === "admit" && args.length === 4) { loadEnv(); return admit(directory, output, review); }
    if (["delist", "withdraw"].includes(command) && args.length === 2) { loadEnv(); return disposition(directory, command === "delist" ? "delisted" : "withdrawn"); }
    if (!directory || args.length !== (["pack", "render"].includes(command) ? 3 : 2)) throw new Error(usage);
    if (command === "build") { build(directory); return check(directory); }
    if (command === "check") return check(directory);
    if (command === "pack") { writeTree(output, inspected(directory).theme.files); return check(output); }
    if (command === "render") { writeTree(output, previewFiles(directory)); return { output }; }
    if (command === "preview") {
        const server = servePreview(directory);
        server.once("listening", () => process.stdout.write(`Theme preview: http://127.0.0.1:${server.address().port}/\n`));
        return null;
    }
    throw new Error(usage);
}

if (require.main === module) {
    try {
        const result = main(process.argv.slice(2));
        if (result) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
