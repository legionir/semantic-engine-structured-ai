#!/usr/bin/env node
"use strict";

const { build, check, inspected, previewFiles, writeTree, servePreview } = require("../agent/os/theme/Maker");
const { admit, admitFile, disposition } = require("../agent/os/theme/Store");
const { describeFile, inspectFile, packFile, previewFile } = require("../agent/os/theme/Archive");
const { reviewFile } = require("../agent/os/theme/ImportReview");
const { load: loadEnv } = require("../agent/config/EnvFile");
const usage = `Usage: node bin/agent-os-theme.js COMMAND ...
  build|check|preview SOURCE_DIRECTORY
  pack|render SOURCE_DIRECTORY NEW_DIRECTORY
  pack-file SOURCE_DIRECTORY NEW_THEME_FILE
  inspect-file THEME_FILE [--notices]
  preview-file THEME_FILE
  review-file THEME_FILE REVIEWED_FILE_DIGEST LOCAL_REVIEW_ID NEW_REVIEW_JSON
  admit-file THEME_FILE REVIEWED_FILE_DIGEST REVIEW_JSON
  admit SOURCE_DIRECTORY REVIEWED_BUNDLE_DIGEST LOCAL_REVIEW_ID
  delist|withdraw BUNDLE_DIGEST`;

function showPreview(server) {
    server.once("listening", () => process.stdout.write(`Theme preview: http://127.0.0.1:${server.address().port}/\n`));
}

function main(args) {
    const [command, directory, output, review] = args;
    if (command === "pack-file" && args.length === 3) return packFile(directory, output);
    if (command === "inspect-file" && (args.length === 2 || (args.length === 3 && output === "--notices"))) {
        return describeFile(inspectFile(directory), output === "--notices");
    }
    if (command === "preview-file" && args.length === 2) {
        const { details, server } = previewFile(directory);
        showPreview(server);
        return details;
    }
    if (command === "review-file" && args.length === 5) return reviewFile(directory, output, review, args[4]);
    if (command === "admit-file" && args.length === 4) { loadEnv(); return admitFile(directory, output, review); }
    if (command === "admit" && args.length === 4) { loadEnv(); return admit(directory, output, review); }
    if (["delist", "withdraw"].includes(command) && args.length === 2) { loadEnv(); return disposition(directory, command === "delist" ? "delisted" : "withdrawn"); }
    if (!directory || args.length !== (["pack", "render"].includes(command) ? 3 : 2)) throw new Error(usage);
    if (command === "build") { build(directory); return check(directory); }
    if (command === "check") return check(directory);
    if (command === "pack") { writeTree(output, inspected(directory).theme.files); return check(output); }
    if (command === "render") { writeTree(output, previewFiles(directory)); return { output }; }
    if (command === "preview") {
        showPreview(servePreview(directory));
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
