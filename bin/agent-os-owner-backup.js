#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { exportLayout, verifyLayout, restoreLayout } = require("../agent/os/OwnerLayoutBackup");

const [command, first, second, ...extra] = process.argv.slice(2);
const usage = "Usage: node bin/agent-os-owner-backup.js export DATA_HOME FILE | verify FILE | restore PARENT FILE";
try {
    if (!first || extra.length || !["export", "verify", "restore"].includes(command) || (command === "verify") === Boolean(second)) {
        console.error(usage);
        process.exitCode = 2;
    } else {
        const target = path.resolve(first);
        const result = command === "verify" ? verifyLayout(target) : (command === "export" ? exportLayout : restoreLayout)(target, path.resolve(second));
        console.log(JSON.stringify(result, null, 2));
    }
} catch (error) {
    console.error(`${error.code || "OS_OWNER_BACKUP_ERROR"}: ${error.message}`);
    process.exitCode = 1;
}
