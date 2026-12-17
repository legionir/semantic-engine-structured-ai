#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const catalog = require("../agent/os/Catalog");
const { validate } = require("../agent/os/Contracts");
const queue = require("../agent/os/TaskStore");
const runner = require("../agent/os/TaskRunner");
const backup = require("../agent/os/Backup");
const { diagnostic } = require("../agent/os/Doctor");

const LIMIT = 64 * 1024;
const usage = "Usage: node bin/agent-os-catalog.js DIRECTORY list|tasks|work-once|doctor; DIRECTORY validate|register|rollback|remove|queue-validation MANIFEST.json; DIRECTORY pause|resume|cancel TASK_ID; DIRECTORY backup *.agent-os-backup.json; PARENT restore *.agent-os-backup.json";

async function loadManifest(file) {
    const stream = fs.createReadStream(file, { highWaterMark: LIMIT });
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
        size += chunk.length;
        if (size > LIMIT) throw new Error("Manifest exceeds 64 KiB.");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function main([directory, operation, input, ...rest]) {
    const noArgument = ["list", "tasks", "work-once", "doctor"];
    const controls = ["pause", "resume", "cancel"];
    const withManifest = ["validate", "register", "rollback", "remove", "queue-validation"];
    if (!directory || rest.length || ![...noArgument, ...withManifest, ...controls, "backup", "restore"].includes(operation) || noArgument.includes(operation) === Boolean(input)) throw new Error(usage);
    const root = path.resolve(directory);
    if (operation === "list") return catalog.list(root);
    if (operation === "doctor") return diagnostic(root);
    if (operation === "tasks") return queue.list(root);
    if (operation === "work-once") return runner.workOnce(root);
    if (operation === "backup") return backup.exportBackup(root, path.resolve(input));
    if (operation === "restore") return backup.restoreBackup(root, path.resolve(input));
    if (controls.includes(operation)) return { changed: queue.control(root, input, operation) };
    const manifest = await loadManifest(input);
    if (operation === "validate") return { valid: Boolean(validate("manifest", manifest)) };
    if (operation === "queue-validation") return { taskId: queue.enqueue(root, manifest) };
    return { result: catalog[operation](root, manifest, { actor: "local-operator", correlationId: randomUUID() }) };
}

main(process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result, null, 2));
}).catch(error => {
    console.error(`${error.code || "OS_CATALOG_ERROR"}: ${error.message}`);
    process.exitCode = 1;
});
