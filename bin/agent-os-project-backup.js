#!/usr/bin/env node
"use strict";

const path = require("node:path");
const backups = require("../agent/os/ProjectSettingsBackup");
const { readTuningKey } = require("../agent/os/ProjectTuningEncryption");
const [command, ...args] = process.argv.slice(2);
const usage = `Usage: node bin/agent-os-project-backup.js export PROJECT_ID FILE | verify FILE | restore NEW_PARENT FILE [--expect-file-sha256 SHA256]
Encrypted: export-sealed PROJECT_ID FILE --key-stdin | verify-sealed FILE --key-stdin | restore-sealed NEW_PARENT FILE --expect-sha256 CHECKSUM --key-stdin`;
const options = new Map([
    ["export", { count: 2, run: (a, b) => backups.exportProjectSettings(a, path.resolve(b)) }],
    ["verify", { count: 1, run: a => backups.verifyProjectSettings(path.resolve(a)) }],
    ["restore", { count: 2, run: (a, b, _key, digest) => backups.restoreProjectSettings(path.resolve(a), path.resolve(b), digest) }],
    ["export-sealed", { count: 2, sealed: true, run: (a, b, key) => backups.exportSealedProjectSettings(a, path.resolve(b), key) }],
    ["verify-sealed", { count: 1, sealed: true, run: (a, _b, key) => backups.verifySealedProjectSettings(path.resolve(a), key) }],
    ["restore-sealed", { count: 2, sealed: true, review: true, run: (a, b, key, digest) => backups.restoreSealedProjectSettings(path.resolve(a), path.resolve(b), key, digest) }]
]);
const selected = options.get(command);
let key;
try {
    const { count, sealed, review, run } = selected ?? {};
    const fileReview = command === "restore" && args.length === count + 2 && args[count] === "--expect-file-sha256";
    const digest = review || fileReview ? args[count + 1] : undefined;
    if (!selected || args.length !== count + (sealed ? 1 : 0) + ((review || fileReview) ? 2 : 0) ||
        args.slice(0, count).some(value => !value || (sealed && value.startsWith("--"))) || (sealed && args.at(-1) !== "--key-stdin") ||
        (review && args[count] !== "--expect-sha256") || ((review || fileReview) && !/^[a-f0-9]{64}$/.test(digest ?? ""))) {
        console.error(usage);
        process.exitCode = 2;
    } else {
        if (sealed) key = readTuningKey(0);
        const [a] = args, b = count === 2 ? args[1] : undefined;
        console.log(JSON.stringify(run(a, b, key, digest), null, 2));
    }
} catch (error) {
    if (error.code?.startsWith("OS_")) console.error(`${error.code}: ${error.message}`);
    else console.error("OS_PROJECT_SETTINGS_BACKUP_ERROR: Could not finish the requested operation. Existing projects were not modified.");
    process.exitCode = 1;
} finally { key?.fill(0); }
