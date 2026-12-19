"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

// Proposal for a private runtime-only fixture, not package.json's files field.
const runtimeTrees = Object.freeze(["agent/", "web/public/", "web/server/"]);
const runtimeFiles = new Set([
    ".env.example", "README.md", "package.json", "web/server.js",
    "bin/agent.js", "bin/agent-os.js", "bin/interactive.js", "bin/backfill-eventstore.js",
    "bin/agent-os-catalog.js", "bin/agent-os-config.js", "bin/agent-os-owner-backup.js", "bin/agent-os-project-backup.js", "bin/agent-os-portable-package.js",
    "docs/agent-os/example-card.json", "docs/agent-os/example-manifest.json", "docs/agent-os/example-service-card.json",
    "docs/agent-os/example-service.json", "docs/agent-os/package-manifest-v1-examples.json"
]);

const localThemeFiles = new Set([
    "bin/agent-os-theme.js", "docs/agent-os/desktop-themes.md", ...[
        "manifest.json", "tokens.json", "compiled/theme.css", "LICENSES/ASSETS.txt",
        "assets/crystal.png", "assets/sky-dark.png", "assets/sky-light.png"
    ].map(file => `themes/agent-os-glass/${file}`)
]);

function allowed(name) {
    return runtimeFiles.has(name) || localThemeFiles.has(name) || runtimeTrees.some(root => name.startsWith(root) && name.length > root.length);
}

function selectedTree(tree) {
    const rows = new TextDecoder("utf-8", { fatal: true }).decode(tree).split("\0");
    if (rows.pop() !== "") throw new Error("Incomplete tracked file inventory.");
    const selected = [];
    const caseFolded = new Set();
    for (const row of rows) {
        const tab = row.indexOf("\t");
        if (tab < 0) throw new Error("Malformed tracked file metadata.");
        const name = row.slice(tab + 1);
        if (!allowed(name)) continue;
        const key = name.toLowerCase();
        if (!/^100(?:644|755) blob [a-f0-9]{40,64}$/.test(row.slice(0, tab)) || /[\\:\x00-\x1f]/.test(name) ||
            name.split("/").some(part => !part || part === "." || part === "..") || caseFolded.has(key)) {
            throw new Error("Non-portable tracked entry in private pack candidate.");
        }
        caseFolded.add(key);
        const [mode, , blob] = row.slice(0, tab).split(" ");
        selected.push({ name, mode, blob });
    }
    if (!Array.from(runtimeFiles).every(name => caseFolded.has(name.toLowerCase()) && selected.some(item => item.name === name))) {
        throw new Error("The candidate is missing a required source file.");
    }
    return selected;
}

function trackedRuntime(tree) { return selectedTree(tree).map(item => item.name); }

function stage(source, area) {
    const run = (command, args, options = {}) => execFileSync(command, args, { cwd: source, timeout: 30000, maxBuffer: 8 * 1024 ** 2, ...options });
    const commit = run("git", ["rev-parse", "--verify", "HEAD"], { encoding: "utf8" }).trim();
    if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error("Could not identify the checked commit.");
    const files = trackedRuntime(run("git", ["ls-tree", "-rz", "--full-tree", commit]));
    const staging = fs.mkdtempSync(path.join(area, "runtime-tree-"));
    const archive = path.join(staging, "source.tar");
    const payload = path.join(staging, "payload");
    fs.mkdirSync(payload, { mode: 0o700 });
    try {
        run("git", ["archive", "--format=tar", "--output", archive, commit, "--", ...files]);
        run("tar", ["--no-same-owner", "-xf", archive, "-C", payload]);
        if (JSON.parse(fs.readFileSync(path.join(payload, "package.json"), "utf8")).private !== true) throw new Error("Only a private package can be staged by this fixture.");
        // Fail if Git export rules unexpectedly omitted any selected file.
        for (const name of files) if (!fs.lstatSync(path.join(payload, name)).isFile()) throw new Error("A selected source file did not export as a regular file.");
        fs.unlinkSync(archive);
        return payload;
    } catch (error) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw error;
    }
}

if (require.main === module) {
    try {
        const [source, area, ...extra] = process.argv.slice(2);
        if (source === "--inventory" && area && extra.length === 1 && /^[a-f0-9]{40}$/.test(extra[0])) {
            const tree = execFileSync("git", ["ls-tree", "-rz", "--full-tree", extra[0]], {
                cwd: path.resolve(area), timeout: 30000, maxBuffer: 8 * 1024 ** 2
            });
            console.log(JSON.stringify(selectedTree(tree)));
            return;
        }
        if (!source || source === "--inventory" || !area || extra.length) throw new Error("Usage: node ci/agent-os-pack-candidate.js REPO PRIVATE_FIXTURE_PARENT");
        console.log(stage(path.resolve(source), path.resolve(area)));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { allowed, trackedRuntime };
