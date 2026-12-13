"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const trust = require("./McpTrustPolicy");
const ProjectStore = require("../projects/ProjectStore");

/* Legacy name-only records are intentionally not reused. */
function digest(value) {

    return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}


function bindingKey(config, projectId, assertHttpUrl, normalizeEndpoint) {

    if (!config?.workspaceRoot || config.transport !== "http" || !config.oauth ||
        !trust.isActive(config) ||
        !trust.serverVisibleTo(config, projectId)) {
        throw Object.assign(new Error("OAuth requires an active HTTP MCP server in this workspace and project"), { code: "MCP_OAUTH_REQUIRED", status: 403 });
    }
    const endpoint = assertHttpUrl(normalizeEndpoint(config.url).href);
    return digest([
        config.name, config.workspaceRoot, projectId || null, config.source, config.origin,
        endpoint, config.scope, [...(config.projects || [])].sort(),
        config.oauth.authorization_server || null, config.oauth.client_id || null,
        config.oauth.client_secret ? digest(config.oauth.client_secret) : null,
        [...(config.oauth.scopes || [])].sort()
    ]);
}


function secretName(binding, kind) {

    return `MCP_OAUTH_V2_${digest([binding, kind]).slice(0, 48).toUpperCase()}`;
}


/* ------------------------------------------------------------- storage */

function metadataFile() {

    return path.join(ProjectStore.resolveDataHome(), "mcp-oauth.json");
}


function readMetadata() {

    try {
        const document = JSON.parse(fs.readFileSync(metadataFile(), "utf8"));
        return document && typeof document.servers === "object" && document.servers ? document.servers : {};
    } catch {
        return {};
    }
}


function writeMetadata(servers) {

    const file = metadataFile();

    fs.mkdirSync(path.dirname(file), { recursive: true });
    require("./McpConfigLoader").writePrivateFile(file, `${JSON.stringify({ servers }, null, 2)}\n`);
}


function metadataOf(server) {

    return readMetadata()[server] || null;
}


function saveMetadata(server, patch) {

    const all = readMetadata();

    all[server] = { ...(all[server] || {}), ...patch };

    writeMetadata(all);

    return all[server];
}


function store() {

    return require("../secrets/SecretStore");
}


function readSecret(server, kind) {

    try {
        return store().resolve(secretName(server, kind));
    } catch {
        return null;
    }
}


function writeSecret(server, kind, value) {

    const name = secretName(server, kind);

    if (value) store().set(name, value);
    else if (store().has(name)) store().remove(name);
}


module.exports = { bindingKey, digest, readMetadata, metadataOf, saveMetadata, writeMetadata, readSecret, writeSecret };
