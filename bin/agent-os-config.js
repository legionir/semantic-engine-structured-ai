#!/usr/bin/env node
"use strict";

const { parseArgs } = require("node:util");
const { load } = require("../agent/config/EnvFile");
const settings = require("../agent/config");
const { parse } = require("../agent/config/ScopedSettings");

const flags = new Map([
    ["temperature", "AGENT_TEMPERATURE"], ["verbose", "AGENT_VERBOSE"],
    ["recent-exchanges", "KEEP_RECENT_EXCHANGES"], ["iterations", "MAX_ITERATIONS"],
    ["parallel-tools", "MAX_PARALLEL_TOOLS"]
]);
const usage = "Usage: node bin/agent-os-config.js [--project ID] [--temperature N] [--verbose true|false] [--recent-exchanges N] [--iterations N] [--parallel-tools N]";
let values;
try {
    ({ values } = parseArgs({ options: { project: { type: "string" }, ...Object.fromEntries([...flags.keys()].map(flag => [flag, { type: "string" }])) } }));
} catch {
    console.error(usage);
    process.exit(2);
}

const session = {};
for (const [flag, key] of flags) {
    if (!Object.hasOwn(values, flag)) continue;
    const value = parse(key, values[flag]);
    if (value === undefined) {
        console.error(`Invalid session value for --${flag}.`);
        process.exit(2);
    }
    session[key] = value;
}

let project = {};
let phase = "configuration";
try {
    load();
    if (values.project !== undefined) {
        phase = "registered project";
        const { registry } = require("../agent/projects");
        const { loadOverlay } = require("../agent/projects/WorkspaceProfile");
        const record = registry().get(values.project);
        if (record.id !== values.project) throw new Error("Not an exact project record.");
        phase = "project settings";
        if (settings.get("PROJECT_FILE_ENABLED") === true) project = loadOverlay(record.id, record.rootPath, { bounded: true }).settings;
    }
    const rows = settings.explainConfiguration(project, session);
    console.log(JSON.stringify({ schemaVersion: 1, settings: rows }, null, 2));
} catch {
    console.error(`Could not read ${phase}. No changes were made.`);
    process.exitCode = 1;
}
