"use strict";

const fs = require("node:fs");
const path = require("node:path");
const integrity = require("./ServerIntegrity");

function applyBuiltServerConfig(config, definition, context, repositorySource) {
    const builtPath = value => /(?:^|[\\/])\.agent[\\/]mcp-servers(?:[\\/]|$)/i.test(value);
    const built = definition.built === true || [config.cwd, config.command, ...config.args].some(value => typeof value === "string" && builtPath(value));

    config.integrity = integrity.normalize(definition.integrity);
    if (built) {
        if (!config.integrity || (context.source !== "runtime" &&
            (definition.built !== true || typeof definition.network !== "boolean" ||
                path.resolve(definition.build_workspace || ".") !== config.workspaceRoot))) {
            throw new Error("agent-built server must be reviewed and saved again with mcp_build reload");
        }
        const root = fs.realpathSync(config.workspaceRoot);
        const expected = path.join(root, ".agent", "mcp-servers", config.name);
        const pinned = fs.realpathSync(config.integrity.dir);
        const entry = config.args.length === 1 ? path.join(pinned, path.basename(config.args[0])) : null;
        const command = config.command;
        const validNode = entry === path.join(expected, "server.js") && command === process.execPath;
        const validPython = entry === path.join(expected, "server.py") && command === (process.platform === "win32" ? "python" : "python3");
        if (pinned !== expected || fs.realpathSync(config.cwd) !== expected ||
            !entry || path.resolve(config.cwd, config.args[0]) !== path.join(path.resolve(config.cwd), path.basename(entry)) ||
            !(validNode || validPython) || !Object.hasOwn(config.integrity.files, path.basename(entry)) ||
            Object.keys(definition.env || {}).length) {
            throw new Error("agent-built server does not match its workspace or pinned launcher");
        }
        config.integrity.dir = pinned;
        config.cwd = expected;
        config.args = [entry];
        config.built = true;
    }

    config.sandbox =
        (config.integrity || repositorySource) && config.workspaceRoot
            ? { root: config.workspaceRoot, network: definition.network === true }
            : null;
}

module.exports = { applyBuiltServerConfig };
