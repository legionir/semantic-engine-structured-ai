"use strict";

const crypto = require("crypto");
const settings = require("../config");
const { httpTransport } = require("./HttpTransport");
const { signRequest } = require("./AwsSigV4");
const ProviderCatalog = require("./ProviderCatalog");
const ProviderResolution = require("./ProviderResolution");

const ROLES = new Set(["MAIN", "L1", "L2", "L3", "SUMMARY"]);

/*
| The upstream model list is cached per (provider, URL, credential):
|   - a success for MODEL_CATALOG_TTL_MS (5 min), then fetched again — it used
|     to be kept for the life of the process, so a provider that added a
|     model never showed it until a restart (the "list does not refresh"
|     report);
|   - a failure for 10 s only (against retry storms) and
|     as the ERROR, never as an empty or stale list;
|   - `refresh: true` (GET /api/models?refresh=1, the picker's Refresh)
|     skips the cache and fetches now.
| Every result carries when it was fetched (fetchedAt).
*/
const catalogCache = new Map();


/* MODEL_CATALOG_TTL_MS, read on every use (default 5 min; 0 = no reuse) */
function catalogTtlMs(settingsStore) {

    const raw = settingsStore && typeof settingsStore.get === "function"
        ? settingsStore.get("MODEL_CATALOG_TTL_MS")
        : undefined;

    if (raw === undefined || raw === null || raw === "") return 300000;

    const value = Number(raw);

    return Number.isFinite(value) && value >= 0 ? value : 300000;
}


function appendPath(baseUrl, suffix) {
    const url = new URL(baseUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
    url.hash = "";
    return url;
}


function modelNames(payload) {
    const entries = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
            ? payload.models
            : Array.isArray(payload?.modelSummaries)
                ? payload.modelSummaries
                : [];

    return [...new Set(entries
        .map(item => String(item?.id || item?.name || item?.modelId || "").replace(/^models\//, ""))
        .filter(Boolean))].sort((a, b) => a.localeCompare(b));
}


function requestFor({ provider, baseUrl, apiKey, store }) {
    const headers = { accept: "application/json" };
    let url;

    if (["openai-compatible", "openai", "openai-responses", "openrouter"].includes(provider)) {
        url = appendPath(baseUrl, "models");
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    } else if (provider === "anthropic") {
        const suffix = new URL(baseUrl).pathname.replace(/\/+$/, "").endsWith("/v1")
            ? "models"
            : "v1/models";
        url = appendPath(baseUrl, suffix);
        headers["x-api-key"] = apiKey;
        headers["anthropic-version"] = "2023-06-01";
    } else if (provider === "gemini") {
        const path = new URL(baseUrl).pathname.replace(/\/+$/, "").endsWith("/v1beta")
            ? "models"
            : "v1beta/models";
        url = appendPath(baseUrl, path);
        if (apiKey) headers["x-goog-api-key"] = apiKey;
    } else if (provider === "azure-openai") {
        const base = new URL(baseUrl);
        if (base.pathname.replace(/\/+$/, "").endsWith("/openai/v1")) {
            url = appendPath(baseUrl, "models");
        } else {
            url = appendPath(baseUrl, "openai/models");
            url.searchParams.set("api-version", store.get("AZURE_OPENAI_API_VERSION"));
        }
        if (apiKey) headers["api-key"] = apiKey;
    } else if (provider === "ollama") {
        const base = new URL(baseUrl);
        base.pathname = base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
        url = appendPath(base.href, "api/tags");
        if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    } else if (provider === "bedrock") {
        const region = store.get("AGENT_PROVIDER_REGION") || "us-east-1";
        url = new URL(`https://bedrock.${region}.amazonaws.com/foundation-models`);
        const accessKeyId = store.get("BEDROCK_ACCESS_KEY_ID");
        const secretAccessKey = store.get("BEDROCK_SECRET_ACCESS_KEY");
        if (apiKey) {
            headers.authorization = `Bearer ${apiKey}`;
        } else {
            if (!accessKeyId || !secretAccessKey) {
                throw Object.assign(
                    new Error("Bedrock model discovery requires AGENT_API_KEY or BEDROCK_ACCESS_KEY_ID and BEDROCK_SECRET_ACCESS_KEY."),
                    { status: 400 }
                );
            }
            Object.assign(headers, signRequest({
                method: "GET",
                url: url.href,
                headers,
                region,
                service: "bedrock",
                accessKeyId,
                secretAccessKey,
                sessionToken: store.get("BEDROCK_SESSION_TOKEN") || undefined
            }));
        }
    } else {
        throw Object.assign(
            new Error(`Model discovery is not supported for provider "${provider}".`),
            { status: 400 }
        );
    }

    return { url: url.href, headers };
}


function requestCacheKey(provider, request, store) {

    const headers = { ...request.headers };
    const isIamSigned = provider === "bedrock" &&
        String(headers.authorization || "").startsWith("AWS4-HMAC-SHA256");

    if (isIamSigned) {
        /* SigV4 timestamps/signatures vary per request; identity is the
           credential set and target, not the ephemeral signature. */
        delete headers.authorization;
        delete headers["x-amz-date"];
        delete headers["x-amz-security-token"];
    }

    const identity = {
        provider,
        url: request.url,
        headers,
        iam: isIamSigned
            ? {
                accessKeyId: store.get("BEDROCK_ACCESS_KEY_ID"),
                secretAccessKey: store.get("BEDROCK_SECRET_ACCESS_KEY"),
                sessionToken: store.get("BEDROCK_SESSION_TOKEN")
            }
            : null
    };

    return crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}


/* { models, fetchedAt } for one upstream request, through the cache */
async function fetchListing({ provider, request, settingsStore, transport, refresh = false }) {

    const key = requestCacheKey(provider, request, settingsStore);
    const cached = catalogCache.get(key);

    if (!refresh && cached && cached.transport === transport && cached.expiresAt > Date.now()) {
        return cached.promise;
    }

    const entry = { transport, expiresAt: Infinity, promise: null };

    entry.promise = (async () => {
        const response = await transport.request({
            method: "GET",
            url: request.url,
            headers: request.headers,
            timeoutMs: 20000
        });

        if (response.status < 200 || response.status >= 300) {
            throw Object.assign(
                new Error(`The ${provider} model endpoint returned HTTP ${response.status}.`),
                { status: 502, upstreamStatus: response.status }
            );
        }

        let payload;
        try {
            payload = JSON.parse(await response.text());
        } catch {
            throw Object.assign(new Error(`The ${provider} model endpoint did not return valid JSON.`), { status: 502 });
        }

        return { models: modelNames(payload), fetchedAt: new Date().toISOString() };
    })().then(
        listing => {
            entry.expiresAt = Date.now() + catalogTtlMs(settingsStore);
            return listing;
        },
        error => {
            /* Avoid retry storms on an unavailable endpoint, but only
               briefly and as the error itself — a failure is never cached
               as an empty list. A changed endpoint/key gets a different
               cache key immediately. */
            entry.expiresAt = Date.now() + 10000;
            throw error;
        }
    );

    catalogCache.set(key, entry);
    return entry.promise;
}


async function fetchModelsForRequest(options) {

    return (await fetchListing(options)).models;
}


/* where a role's model list comes from: the provider its EFFECTIVE model
   resolves to (its layer, else MAIN's — item 9), through the same
   ProviderResolution every request uses; with no model, the role's
   explicit endpoint (so a first model can be picked) */
function endpointForRole(role, settingsStore) {

    const own = specificModel(settingsStore.get(`ENDPOINT_${role}_MODEL`));
    const chosen = own || (role !== "MAIN" ? specificModel(settingsStore.get("ENDPOINT_MAIN_MODEL")) : "");

    if (chosen) {
        const resolved = ProviderResolution.resolveProvider(settingsStore, role, chosen);

        if (resolved.error) {
            throw Object.assign(new Error(resolved.error.message), { status: 400, code: resolved.error.code });
        }

        if (resolved.provider_id) {
            const entries = ProviderCatalog.parse(settingsStore.get("PROVIDERS"));
            const entry = ProviderCatalog.findEntry(entries, resolved.provider_id);
            return { provider: entry.type, providerName: entry.id, request: requestForEntry(entry, settingsStore) };
        }

        return {
            provider: resolved.provider_type,
            providerName: resolved.provider_type,
            request: requestFor({ provider: resolved.provider_type, baseUrl: resolved.base_url, apiKey: resolved.api_key, store: settingsStore })
        };
    }

    const primary = ProviderResolution.primaryBaseUrl(settingsStore, role);

    if (!primary.baseUrl) {
        throw Object.assign(
            new Error(`Role ${role} has no model and no endpoint: pick a model from a provider (LLM settings → Providers) or set AGENT_BASE_URL.`),
            { status: 400, code: "no_endpoint" }
        );
    }

    const provider = String(settingsStore.get("AGENT_PROVIDER") || "openai-compatible");
    const apiKey = settingsStore.get(`ENDPOINT_${role}_API_KEY`) || settingsStore.get("AGENT_API_KEY");
    return { provider, providerName: provider, request: requestFor({ provider, baseUrl: primary.baseUrl, apiKey, store: settingsStore }) };
}


/* the model a role runs on: its layer model; "auto-switch" is no model */
function specificModel(value) {

    const text = String(value || "").trim();

    return text && text !== "auto-switch" ? text : "";
}


/* one PROVIDERS entry as a model-list request: its own endpoint, key and vendor fields */
function requestForEntry(entry, settingsStore) {

    const apiKey = ProviderCatalog.resolveApiKey(entry);
    const store = {
        get: key => {
            if (key === "AGENT_PROVIDER_REGION" && entry.region) return entry.region;
            if (key === "AZURE_OPENAI_API_VERSION" && entry.apiVersion) return entry.apiVersion;
            return settingsStore.get(key);
        }
    };

    return requestFor({ provider: entry.type, baseUrl: entry.baseUrl, apiKey, store });
}


/* one listing: { models, fetchedAt } (a role's or one PROVIDERS entry's) */
async function listModelsDetailed({ role = "MAIN", provider = null, refresh = false, settingsStore = settings, transport = httpTransport } = {}) {

    /* item 27: ?provider=<id> lists one PROVIDERS entry; unknown is 404 */
    if (provider) {

        const entries = ProviderCatalog.parse(settingsStore.get("PROVIDERS"));
        const entry = ProviderCatalog.findEntry(entries, provider);

        if (!entry) {
            throw Object.assign(
                new Error(`unknown provider "${provider}"`),
                { status: 404 }
            );
        }

        /* the entry's own baseUrl and key — never AGENT_BASE_URL */
        return fetchListing({
            provider: entry.type,
            request: requestForEntry(entry, settingsStore),
            settingsStore,
            transport,
            refresh
        });
    }

    const roleName = String(role).toUpperCase();
    if (!ROLES.has(roleName)) {
        throw Object.assign(new Error("role must be MAIN, L1, L2, L3 or SUMMARY."), { status: 400 });
    }

    const endpoint = endpointForRole(roleName, settingsStore);
    return fetchListing({ provider: endpoint.provider, request: endpoint.request, settingsStore, transport, refresh });
}


async function listModels(options = {}) {

    return (await listModelsDetailed(options)).models;
}


async function listModelCatalog({ settingsStore = settings, transport = httpTransport, refresh = false } = {}) {

    const byRole = Object.create(null);
    const errors = Object.create(null);
    const errorKinds = Object.create(null);
    const statuses = Object.create(null);
    const fetchedAt = Object.create(null);
    let mainModels = [];

    try {
        const listing = await listModelsDetailed({ role: "MAIN", settingsStore, transport, refresh });
        mainModels = listing.models;
        byRole.MAIN = mainModels;
        fetchedAt.MAIN = listing.fetchedAt;
    } catch (error) {
        errors.MAIN = error.message;
        errorKinds.MAIN = catalogErrorKind(error);
        statuses.MAIN = error.status || 502;
        byRole.MAIN = [];
    }

    /* a layer with its own endpoint or its own model lists on its own;
       the others inherit MAIN's list (the cache shares one upstream call) */
    const explicitRoles = [...ROLES].filter(role =>
        role !== "MAIN" && (
            settingsStore.get(`ENDPOINT_${role}_BASE_URL`) ||
            settingsStore.get(`ENDPOINT_${role}_API_KEY`) ||
            specificModel(settingsStore.get(`ENDPOINT_${role}_MODEL`))
        )
    );

    await Promise.all([...ROLES].filter(role => role !== "MAIN").map(async role => {
        if (!explicitRoles.includes(role)) {
            byRole[role] = mainModels;
            if (fetchedAt.MAIN) fetchedAt[role] = fetchedAt.MAIN;
            if (errors.MAIN) errors[role] = errors.MAIN;
            if (errorKinds.MAIN) errorKinds[role] = errorKinds.MAIN;
            return;
        }

        try {
            const listing = await listModelsDetailed({ role, settingsStore, transport, refresh });
            byRole[role] = listing.models;
            fetchedAt[role] = listing.fetchedAt;
        } catch (error) {
            /* a role whose own provider failed shows its error and no
               list — never MAIN's list, which belongs to another provider */
            errors[role] = error.message;
            errorKinds[role] = catalogErrorKind(error);
            statuses[role] = error.status || 502;
            byRole[role] = [];
        }
    }));

    if (Object.values(byRole).every(models => models.length === 0) && Object.keys(errors).length > 0) {
        const allStatuses = Object.values(statuses);
        const status = allStatuses.length > 0 && allStatuses.every(code => code === 400) ? 400 : 502;
        throw Object.assign(
            new Error(errors.MAIN || Object.values(errors)[0] || "No model catalog is available."),
            { status, errors: { ...errors }, kind: errorKinds.MAIN || Object.values(errorKinds)[0] || "unknown", error_kinds: { ...errorKinds } }
        );
    }

    return { models: mainModels, byRole, errors, error_kinds: errorKinds, fetched_at: fetchedAt };
}


/*
| What kind of failure a model-list load was (C3-3 / G6-2): the picker
| says what to fix instead of showing the raw message alone.
|   auth          the provider refused the key (HTTP 401/403)
|   not_found     no model list at that URL (HTTP 404)
|   rate_limited  HTTP 429
|   upstream      the provider failed (HTTP 5xx)
|   bad_response  the endpoint answered, but not with a model list
|   unreachable   no answer: refused, DNS, timeout, reset
|   config        our own settings are incomplete or wrong (status 400)
|   unknown       anything else
*/
function catalogErrorKind(error) {

    if (!error) return "unknown";
    if (typeof error.kind === "string" && error.kind) return error.kind;

    const upstream = Number(error.upstreamStatus) || 0;

    if (upstream === 401 || upstream === 403) return "auth";
    if (upstream === 404) return "not_found";
    if (upstream === 429) return "rate_limited";
    if (upstream >= 500) return "upstream";
    if (upstream) return "unknown";

    const text = `${error.code || ""} ${error.name || ""} ${error.message || ""} ${error.cause?.code || ""}`;

    if (/did not return valid JSON|no model list/i.test(text)) return "bad_response";
    if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|AbortError|TimeoutError|timed? ?out|fetch failed|socket hang up/i.test(text)) return "unreachable";
    if (Number(error.status) === 400 || error.code === "no_endpoint") return "config";

    return "unknown";
}


function clearModelCatalogCache() {
    catalogCache.clear();
}


module.exports = {
    listModels,
    listModelsDetailed,
    listModelCatalog,
    clearModelCatalogCache,
    catalogErrorKind,
    modelNames,
    requestFor,
    ROLES,
    catalogTtlMs
};
