"use strict";

const fs = require("node:fs");

const required = Object.freeze([
    "package.json", "bin/agent.js", "bin/agent-os-catalog.js", "bin/agent-os-owner-backup.js", "agent/os/ManifestWorker.js",
    "web/public/desktop.html", "web/public/desktop/main.js", "docs/agent-os/example-card.json"
]);
const development = Object.freeze(["test", "ci", ".github"]);
const safeEnvExample = ".env.example";
const privateName = /^(?:\.env(?:rc)?(?:\..*)?|\.npmrc|\.netrc|\.ssh|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:key|pem|pfx|p12))$/i;
const size = value => Number.isSafeInteger(value) && value >= 0;

function review(input) {
    if (!Array.isArray(input) || input.length !== 1) throw new Error("Expected one npm pack inventory.");
    const [pack] = input;
    if (!pack || typeof pack.name !== "string" || typeof pack.version !== "string" || !Array.isArray(pack.files) ||
        !size(pack.size) || !size(pack.unpackedSize) || pack.entryCount !== pack.files.length) throw new Error("Invalid npm pack inventory.");
    const paths = new Set();
    const developmentCounts = Object.fromEntries(development.map(root => [root, 0]));
    let privateNameCandidates = 0;
    for (const file of pack.files) {
        const name = file?.path;
        if (typeof name !== "string" || /[\\:\x00-\x1f]/.test(name) || !size(file.size)) throw new Error("Invalid packed entry.");
        const segments = name.split("/");
        if (segments.some(part => !part || part === "." || part === "..") || paths.has(name)) throw new Error("Non-canonical or duplicate packed entry.");
        paths.add(name);
        if (Object.hasOwn(developmentCounts, segments[0])) developmentCounts[segments[0]]++;
        if (name !== safeEnvExample && segments.some(part => privateName.test(part))) privateNameCandidates++;
    }
    const missingPreviewFiles = required.filter(name => !paths.has(name));
    const previewInventoryPass = missingPreviewFiles.length === 0 && privateNameCandidates === 0;
    const knownDevelopmentFiles = Object.values(developmentCounts).reduce((total, count) => total + count, 0);
    return { schemaVersion: 1, package: { name: pack.name, version: pack.version }, files: paths.size,
        bytes: { compressed: pack.size, unpacked: pack.unpackedSize }, missingPreviewFiles,
        developmentCounts, privateNameCandidates, previewInventoryPass,
        releaseReview: !previewInventoryPass || knownDevelopmentFiles ? "blocked-by-inventory" : "manual-review-required",
        limits: "File names and metadata only. No content or secret scan, release policy, name ownership, install, or publication proof." };
}

if (require.main === module) {
    try {
        const [input, mode, ...extra] = process.argv.slice(2);
        if (!input || (mode !== undefined && mode !== "--verify-preview") || extra.length) throw new Error("Usage: node ci/agent-os-pack-review.js PACK-INVENTORY.json [--verify-preview]");
        const result = review(JSON.parse(fs.readFileSync(input, "utf8")));
        console.log(JSON.stringify(result, null, 2));
        if (mode === "--verify-preview" && !result.previewInventoryPass) process.exitCode = 1;
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { review };
