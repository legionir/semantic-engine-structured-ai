#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { exportLayout, verifyLayout, restoreLayout } = require("../agent/os/OwnerLayoutBackup");
const { exportState, verifyState, restoreState, readOwnerStateKey } = require("../agent/os/OwnerStateBackup");

const [command, first, second, ...extra] = process.argv.slice(2);
const usage = "Usage: node bin/agent-os-owner-backup.js export DATA_HOME FILE | verify FILE | restore PARENT FILE [--expect-file-sha256 SHA256]";
const stateUsage = "Encrypted preview state: export-state DATA_HOME CATALOG_DIR FILE --key-stdin | verify-state FILE --key-stdin | restore-state PARENT FILE --expect-sha256 CHECKSUM --key-stdin";
const guardedRestore = command === "restore" && extra.length === 2 && extra[0] === "--expect-file-sha256" && /^[a-f0-9]{64}$/.test(extra[1]);
let key;
function stateCommand(operation, args) {
    const [a, b, c, d] = args;
    const valid = args.at(-1) === "--key-stdin" && (
        operation === "export-state" ? args.length === 4 && [a, b, c].every(value => value && !value.startsWith("--")) :
        operation === "verify-state" ? args.length === 2 && a && !a.startsWith("--") :
        args.length === 5 && [a, b].every(value => value && !value.startsWith("--")) && c === "--expect-sha256" && /^[a-f0-9]{64}$/.test(d));
    if (!valid) {
        console.error(stateUsage);
        process.exitCode = 2;
        return;
    }
    key = readOwnerStateKey(0);
    return operation === "export-state" ? exportState(path.resolve(a), path.resolve(b), path.resolve(c), key) :
        operation === "verify-state" ? verifyState(path.resolve(a), key) : restoreState(path.resolve(a), path.resolve(b), d, key);
}

try {
    if (["export-state", "verify-state", "restore-state"].includes(command)) {
        const result = stateCommand(command, process.argv.slice(3));
        if (result) console.log(JSON.stringify(result, null, 2));
    } else if (!first || (extra.length && !guardedRestore) || !["export", "verify", "restore"].includes(command) || (command === "verify") === Boolean(second)) {
        console.error(usage);
        process.exitCode = 2;
    } else {
        const target = path.resolve(first);
        const result = command === "verify" ? verifyLayout(target) : command === "export" ? exportLayout(target, path.resolve(second)) :
            restoreLayout(target, path.resolve(second), guardedRestore ? extra[1] : undefined);
        console.log(JSON.stringify(result, null, 2));
    }
} catch (error) {
    if (command?.endsWith("-state") && error.code === "RUN_LOCKED") {
        console.error("RUN_LOCKED: An owner layout or Notes writer holds a lock. No backup was exported.");
    } else if (command?.endsWith("-state") && !error.code?.startsWith("OS_")) {
        console.error("OS_OWNER_STATE_IO: Could not finish the requested operation. Existing preview stores were not changed.");
    } else console.error(`${error.code || "OS_OWNER_BACKUP_ERROR"}: ${error.message}`);
    process.exitCode = 1;
} finally { key?.fill(0); }
