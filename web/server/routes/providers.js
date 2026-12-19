"use strict";

/* Admin-only provider edits. Validate and compare the target row before
   creating a credential; unrelated rows are copied from the current list. */
const crypto = require("node:crypto");
const core = require("../../../agent");
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

const catalog = core.ProviderCatalog;
const secretStore = core.SecretStore;
const ROUTE = /^\/api\/settings\/providers\/([^/]+)(\/enabled)?$/;
const EDITABLE = ["type", "baseUrl", "region", "apiVersion", "maxTokens", "idleTimeoutMs", "streamUsage"];
const revisionKey = crypto.randomBytes(32);
const revisionEpoch = new Map();

function fail(status, code, message) {
    throw Object.assign(new Error(message), { status, code });
}

function revisionOf(row) {
    return row ? crypto.createHmac("sha256", revisionKey)
        .update(JSON.stringify([revisionEpoch.get(row.id) || null, row])).digest("base64url") : null;
}

function providerView(row) {
    return row ? catalog.parse(JSON.stringify([row]))[0] : null;
}

function currentRows(settings) {
    const raw = String(settings.get("PROVIDERS") || "").trim();
    /* Never rewrite an invalid list. Keep unrecognized operator fields on
       rows we did not edit. */
    catalog.parse(raw);
    return JSON.parse(raw || "[]");
}

function compareRevision(body, current, operation) {
    if (!Object.hasOwn(body, "revision")) fail(428, "PROVIDER_REVISION_REQUIRED", "Reload this provider before saving.");
    const revision = body.revision;
    if (operation === "edit" && revision === null && !current) return;
    if (!current || typeof revision !== "string" || revision !== revisionOf(current)) {
        fail(409, "PROVIDER_REVISION_CONFLICT", "This provider changed. Reload it before saving.");
    }
}

function checkDestination(provider, writesKey) {
    const url = new URL(provider.baseUrl);
    if (url.username || url.password || url.hash || url.search) {
        fail(400, "PROVIDER_INVALID_DESTINATION", "Use a provider base URL without credentials, a query or a fragment.");
    }
    if (!writesKey) return url.href;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !loopback) {
        fail(400, "PROVIDER_INSECURE_DESTINATION", "Use HTTPS when saving a key for a non-loopback provider.");
    }
    if (provider.type === "bedrock" && !/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(provider.region || "")) {
        fail(400, "PROVIDER_INVALID_REGION", "Set an explicit Bedrock region before saving a key.");
    }
    return url.href;
}

function keyIntent(body) {
    if (!Object.hasOwn(body, "apiKey")) return undefined;
    if (body.apiKey === null) return null;
    if (typeof body.apiKey !== "string" || !body.apiKey.trim() || body.apiKey.length > 16384 ||
        /[\x00-\x1f\x7f]/.test(body.apiKey) || /^\s*\$\{secret:/.test(body.apiKey)) {
        fail(400, "PROVIDER_INVALID_KEY", "Supply a non-empty API key or null to clear it.");
    }
    return body.apiKey;
}

function isReferenced(settings, id) {
    const matches = value => typeof value === "string" && value.trim().startsWith(`${id}/`);
    for (const role of ["MAIN", "L1", "L2", "L3", "SUMMARY"]) {
        if (matches(settings.get(`ENDPOINT_${role}_MODEL`)) ||
            catalog.parseRoleFallbacks(role, settings.get(`ENDPOINT_${role}_FALLBACKS`)).some(matches)) return true;
    }
    if (isInChain(settings, id)) return true;
    const agents = JSON.parse(String(settings.get("AGENT_OVERRIDES") || "").trim() || "{}");
    return Object.values(agents || {}).some(item => matches(item?.model));
}

function isInChain(settings, id) {
    return ["MAIN", "L1", "L2", "L3", "SUMMARY"].some(role => {
        const value = settings.get(`ENDPOINT_${role}_MODEL_CHAIN`);
        return typeof value === "string" && value.includes(`"${id}/`);
    });
}

function referenceName(row) {
    return typeof row?.apiKey === "string" && row.apiKey.startsWith("${secret:") ? row.apiKey.slice(9, -1) : null;
}

function discard(shared, name, binding) {
    if (!name) return;
    try {
        secretStore.discardProviderKey(name, binding);
    } catch {
        /* A discarded name cannot point at a new destination. Keep the
           successful settings outcome; log only the generic cleanup issue. */
        shared.logs?.error("settings", "An unused provider credential could not be removed from disk.");
    }
}

function save(shared, rows, next, previous, key) {
    const { runtime } = shared;
    const destination = next ? catalog.bindingFor(providerView(next)) : null;
    const oldBinding = previous ? catalog.bindingFor(providerView(previous)) : null;
    const oldName = referenceName(previous);
    let staged;
    if (typeof key === "string") {
        try {
            staged = secretStore.createProviderKey(destination, key);
        } catch {
            fail(500, "PROVIDER_SECRET_PERSIST_FAILED", "The provider key could not be saved; no change was applied.");
        }
        next.apiKey = "${secret:" + staged + "}";
    }
    try {
        runtime.settings.set("PROVIDERS", JSON.stringify(rows));
    } catch (error) {
        /* Rollback only on a confirmed persistence failure. A change
           listener could throw after the new reference is already live. */
        if (error.code === "SETTINGS_PERSIST_FAILED") discard(shared, staged, destination);
        throw error;
    }
    const id = (next || previous).id;
    if (next) revisionEpoch.set(id, crypto.randomBytes(16).toString("hex"));
    else revisionEpoch.delete(id);
    if (oldName !== referenceName(next)) discard(shared, oldName, oldBinding);
    core.ModelCatalog.clearModelCatalogCache();
    const setting = runtime.settings.describe(runtime.settings.definitionOf("PROVIDERS"));
    runtime.events.emit("settings:changed", { key: "PROVIDERS", value: setting.value, source: setting.source });
    return setting;
}

function edit(rows, current, body, id) {
    compareRevision(body, current, "edit");
    if (Object.keys(body).some(key => key !== "revision" && key !== "apiKey" && !EDITABLE.includes(key))) {
        fail(400, "PROVIDER_INVALID_EDIT", "The provider edit includes an unsupported field.");
    }
    const next = { ...(current || {}), id };
    for (const field of EDITABLE) if (Object.hasOwn(body, field)) next[field] = body[field];
    const key = keyIntent(body);
    if (key !== undefined) {
        next.apiKey = "";
        delete next.keyQuarantined;
    }
    const parsed = providerView(next);
    const canonicalUrl = checkDestination(parsed, typeof key === "string");
    if (Object.hasOwn(body, "baseUrl")) next.baseUrl = canonicalUrl;
    if (current?.apiKey && key === undefined && catalog.bindingFor(parsed) !== catalog.bindingFor(providerView(current))) {
        fail(409, "PROVIDER_KEY_REAUTHORIZATION_REQUIRED", "Changing the provider destination requires a replacement key or explicitly clearing the existing key.");
    }
    /* A previously shared legacy key must not become usable by the last
       entry just because its peer was edited/deleted. Quarantine peers until
       an operator explicitly supplies new keys or clears them. */
    const sharedRef = current?.apiKey;
    if (key !== undefined && sharedRef) {
        rows = rows.map(row => row !== current && row.apiKey === sharedRef ? { ...row, keyQuarantined: true } : row);
    }
    rows = current ? rows.map(row => row === current ? next : row) : [...rows, next];
    catalog.parse(JSON.stringify(rows));
    return { next, rows, key };
}

module.exports = async function ProviderRoutes(shared, request) {
    const { runtime } = shared;
    const { pathname, req, requireAdmin, res } = request;
    const match = ROUTE.exec(pathname);
    const toggle = Boolean(match?.[2]);
    if (!match || (toggle ? req.method !== "POST" : !["GET", "PATCH", "DELETE"].includes(req.method))) return false;
    if (requireAdmin()) return true;

    try {
        const id = decodeURIComponent(match[1]);
        if (!/^[a-z0-9_-]+$/.test(id)) fail(400, "PROVIDER_INVALID_ID", "The provider id is not valid.");
        const method = req.method;
        const body = method === "GET" ? {} : await readBody(req, { maxBytes: 128 * 1024 });
        if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "PROVIDER_INVALID_EDIT", "Expected a JSON object.");

        // No await between loading the current row and committing the update.
        let rows = currentRows(runtime.settings);
        const current = rows.find(row => row.id === id);
        if ((method === "GET" || toggle) && !current) fail(404, "PROVIDER_NOT_FOUND", `unknown provider "${id}"`);
        if (method === "GET") {
            sendJson(res, 200, { provider: providerView(current), revision: revisionOf(current) });
            return true;
        }

        let next;
        let key;
        if (toggle) {
            if (typeof body.enabled !== "boolean") fail(400, "PROVIDER_INVALID_EDIT", "enabled must be true or false");
            if (Object.hasOwn(body, "revision")) compareRevision(body, current, "toggle");
            if (!body.enabled && isInChain(runtime.settings, id)) {
                fail(409, "PROVIDER_IN_USE", "Remove this provider from model routing chains before disabling it.");
            }
            next = { ...current };
            if (body.enabled) delete next.enabled;
            else next.enabled = false;
            rows = rows.map(row => row === current ? next : row);
        } else if (method === "DELETE") {
            compareRevision(body, current, "delete");
            if (isReferenced(runtime.settings, id)) fail(409, "PROVIDER_IN_USE", "Point the layers, model routing chains or agent overrides elsewhere before deleting this provider.");
            next = null;
            rows = rows.filter(row => row !== current).map(row => current.apiKey && row.apiKey === current.apiKey ? { ...row, keyQuarantined: true } : row);
        } else {
            ({ next, rows, key } = edit(rows, current, body, id));
        }
        const setting = save(shared, rows, next, current, key);
        const provider = toggle ? { id, enabled: body.enabled } : providerView(next);
        sendJson(res, 200, { provider, revision: revisionOf(next), setting });
    } catch (error) {
        sendJson(res, error.status || 400, { error: error.message, ...(error.code && error.code !== "SETTINGS_PERSIST_FAILED" ? { code: error.code } : {}) });
    }
    return true;
};
