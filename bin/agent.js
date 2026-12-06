#!/usr/bin/env node

"use strict";

/*
| Legacy executable facade — EXECUTION_PLAN Phase 26.
| Parsing, command dispatch, output and lifecycle live in agent/cli/.
*/

/*
| A served console first counts its boots after an update: a new version
| that keeps dying before it confirms is rolled back (agent/update/UpdateSwap).
| Before anything else, so a broken module further down cannot skip it.
*/
if (require.main === module && process.argv.slice(2).some(arg => arg === "--serve" || arg === "-s")) {
    try {
        require("../agent/update/UpdateSwap").bootGuard(require("path").resolve(__dirname, ".."));
    } catch (error) {
        process.stderr.write(`agent: the update check was skipped (${error.message})\n`);
    }
}

/* .env before any module reads a setting (agent/config/EnvFile.js) */
if (require.main === module) {
    try {
        require("../agent/config/EnvFile").load();
        /* AGENT_MODEL is no longer read: say so once instead of ignoring it silently */
        require("../agent/config/EnvFile").warnIgnoredOnce();
    } catch (error) {
        process.stderr.write(`agent: ${error.message}\n`);
        process.exit(2);
    }
}

/* R33: one line per distinct process warning, not one per construction */
require("../agent/runtime/ProcessWarnings").install();

const cli = require("../agent/cli");


if (require.main === module) {
    cli.main().catch(error => {
        process.stderr.write(`agent: ${error.stack || error.message}\n`);
        process.exit(cli.EXIT.FAILED);
    });
}


module.exports = cli;
