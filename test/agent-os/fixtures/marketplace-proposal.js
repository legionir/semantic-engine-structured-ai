"use strict";

// Design verification only. In-memory fixtures, with no GitHub, identity,
// network, install, publication, or application runtime implementation.
const { createHash } = require("node:crypto");
const sampleApp = require("../../../docs/agent-os/example-card.json");
const codec = import("../../../web/public/shared/portable-package.mjs");
const FIXTURE_DESTINATION = "unpublished-fixture-catalog";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const error = code => Object.assign(new Error(code), { code });
const keyFor = (id, version) => `${id}@${version}`;
const REJECTED = "FIXTURE_UNSUPPORTED_SUBMISSION";

function localCatalog() {
    const reviewed = new WeakMap();
    const entries = new Map(), knownPackages = new Map();

    async function review(catalogId, bytes) {
        const { inspectInput, MAX_BUNDLE } = await codec;
        if (typeof catalogId !== "string" || !/^fixture\.[a-z0-9]+(?:[.-][a-z0-9]+)*(?![\s\S])/.test(catalogId) ||
            catalogId.length > 64 || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BUNDLE) throw error(REJECTED);
        const chosen = Buffer.from(bytes);
        let inspected;
        try {
            const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(chosen));
            inspected = await inspectInput(input);
        } catch (cause) {
            throw Object.assign(error(REJECTED), { cause });
        }
        if (inspected.direction !== "restore") throw error(REJECTED);
        const { id: packageId, version, name, type, body } = inspected.definition;
        const selection = Object.freeze({ catalogId, packageId, version, name, type, body,
            artifactSha256: digest(chosen), payloadSha256: inspected.sha256, destination: FIXTURE_DESTINATION });
        reviewed.set(selection, chosen.length);
        return selection;
    }

    function listReviewed(selection, exactBytes) {
        if (!reviewed.has(selection) || !Buffer.isBuffer(exactBytes) || exactBytes.length !== reviewed.get(selection) ||
            digest(exactBytes) !== selection.artifactSha256) throw error("FIXTURE_REVIEW_REQUIRED");
        const { catalogId, packageId, version, name, type, artifactSha256 } = selection;
        const key = keyFor(catalogId, version);
        if (entries.has(key)) throw error("FIXTURE_VERSION_OCCUPIED");
        if (knownPackages.has(catalogId) && knownPackages.get(catalogId) !== packageId) throw error("FIXTURE_CATALOG_ID_OCCUPIED");
        const indexEntry = Object.freeze({ catalogId, packageId, version, name, type, artifactSha256,
            path: `entries/${catalogId}/${version}/package.json`, state: "listed-in-fixture" });
        entries.set(key, indexEntry);
        knownPackages.set(catalogId, packageId);
        reviewed.delete(selection);
        return indexEntry;
    }

    function withdraw(catalogId, version, artifactSha256) {
        const key = keyFor(catalogId, version);
        const row = entries.get(key);
        if (!row || row.state !== "listed-in-fixture" || row.artifactSha256 !== artifactSha256) throw error("FIXTURE_CURRENT_ENTRY_REQUIRED");
        const withdrawn = Object.freeze({ ...row, state: "withdrawn-in-fixture" });
        entries.set(key, withdrawn);
        return withdrawn;
    }

    return Object.freeze({ review, listReviewed, withdraw, visible: () => [...entries.values()].filter(row => row.state === "listed-in-fixture") });
}

async function fixtureArtifact(manifest = sampleApp) {
    const { inspectInput } = await codec;
    const checked = await inspectInput(manifest);
    return Buffer.from(JSON.stringify(checked.output, null, 2) + "\n");
}

async function demo() {
    const catalogId = "fixture.welcome-card";
    const archive = await fixtureArtifact();
    const catalog = localCatalog();
    const selection = await catalog.review(catalogId, archive);
    const beforeDecision = catalog.visible();
    // Simulates the maintainer's separate choice; no external listing occurs.
    const entry = catalog.listReviewed(selection, archive);
    const afterDecision = catalog.visible();
    catalog.withdraw(catalogId, entry.version, entry.artifactSha256);
    return { fixtureOnly: true, reviewed: selection, visibleBeforeDecision: beforeDecision, visibleAfterDecision: afterDecision,
        visibleAfterWithdrawal: catalog.visible(), installs: 0, externalPublications: 0 };
}

if (require.main === module) demo().then(result => console.log(JSON.stringify(result, null, 2))).catch(cause => {
    console.error(cause.message);
    process.exitCode = 1;
});

module.exports = { localCatalog, fixtureArtifact, demo };
