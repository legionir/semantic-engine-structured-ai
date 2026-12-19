"use strict";

/*
|--------------------------------------------------------------------------|
| One provider resolution for every request path
|--------------------------------------------------------------------------|
|
| MAIN, the sub-agent layers (L1–L3), the summariser, compaction, the
| discussion personas, the model list and the doctor all ask this module
| where a model runs: which provider, its base URL, the endpoint, the key
| and the auth headers. Nothing else builds an endpoint, so a summariser
| on "numes/deepseek/…" goes to numes exactly like MAIN would.
|
| The rule: an EXPLICIT provider is the only source of truth.
|
|   "id/model"   the PROVIDERS entry "id" (its baseUrl and key)
|   "model"      no provider named: only an endpoint the operator set
|                explicitly (ENDPOINT_<ROLE>_BASE_URL, else AGENT_BASE_URL,
|                or the vendor endpoint of an AGENT_PROVIDER adapter
|                other than openai-compatible)
|   "default/x", an unknown id, or a bare model with no explicit endpoint
|                → an error (code unknown_provider / no_endpoint) that
|                names the role and the provider; nothing is sent
|
| There is no hardcoded endpoint and no global model fallback.
|--------------------------------------------------------------------------|
*/

const ProviderCatalog = require("./ProviderCatalog");
const { adapterFor } = require("./ProviderRegistry");


/* the adapter's own vendor endpoint (Anthropic's, OpenAI's…); none for openai-compatible */
function vendorBaseUrl(type, entry = {}) {

    if (!type || type === "openai-compatible") return "";

    const Adapter = adapterFor(type);

    if (!Adapter || typeof Adapter.prototype.defaultBaseUrl !== "function") return "";

    try {
        return String(Adapter.prototype.defaultBaseUrl.call({ spec: entry }, entry) || "");
    } catch {
        return "";
    }
}


function trimSlash(value) {

    return String(value || "").trim().replace(/\/+$/, "");
}


/* the URL a request of this provider type is sent to (a stable key for logs and the rate limiter) */
function chatEndpoint(type, baseUrl) {

    const base = trimSlash(baseUrl);

    if (!base) return "";

    if (type === "openai-responses") return `${base}/responses`;
    if (type === "ollama") return `${base.replace(/\/v1$/, "")}/api/chat`;
    if (["openai-compatible", "openai", "openrouter"].includes(type || "openai-compatible")) {
        return `${base}/chat/completions`;
    }

    return base;
}


/* the auth headers of a provider type (the adapters set the same) */
function authHeaders(type, apiKey) {

    if (!apiKey) return {};

    if (type === "anthropic") return { "x-api-key": apiKey };
    if (type === "gemini") return { "x-goog-api-key": apiKey };
    if (type === "azure-openai") return { "api-key": apiKey };

    return { Authorization: `Bearer ${apiKey}` };
}


/* an explicit primary endpoint: a base URL the operator set, or a vendor adapter */
function primaryBaseUrl(settings, role) {

    const own = trimSlash(role ? settings.get(`ENDPOINT_${role}_BASE_URL`) : "");

    if (own) return { baseUrl: own, source: `ENDPOINT_${role}_BASE_URL` };

    const global = trimSlash(settings.get("AGENT_BASE_URL"));

    if (global) return { baseUrl: global, source: "AGENT_BASE_URL" };

    const type = String(settings.get("AGENT_PROVIDER") || "openai-compatible");
    const vendor = vendorBaseUrl(type, { region: settings.get("AGENT_PROVIDER_REGION") || undefined });

    return vendor ? { baseUrl: trimSlash(vendor), source: "AGENT_PROVIDER" } : { baseUrl: "", source: null };
}


function hasPrimaryEndpoint(settings, role) {

    return Boolean(primaryBaseUrl(settings, role).baseUrl);
}


function fail(code, message, extra = {}) {

    return { error: { code, message }, ...extra };
}


/*
| The provider a role's chosen model runs on.
| → { model, provider, provider_id?, provider_type, provider_source,
|     base_url, endpoint, api_key, headers }
|   or { model, provider, error: { code, message } } (never throws)
*/
function resolveProvider(settings, role, chosen, { namedOnly = false } = {}) {

    const roleName = role || "MAIN";
    const text = String(chosen || "").trim();

    if (!text) {
        return fail("no_model", `No model is configured for role ${roleName}; set ENDPOINT_${roleName}_MODEL in the Layers settings.`, { model: "", provider: null });
    }

    let entries;

    try {
        entries = ProviderCatalog.parse(settings.get("PROVIDERS"));
    } catch (error) {
        return fail("invalid_providers", `Role ${roleName} cannot resolve its provider: ${error.message}`, { model: text, provider: null });
    }

    const primary = primaryBaseUrl(settings, roleName);
    let ref;

    try {
        ref = ProviderCatalog.resolveRef(text, entries, { primaryEndpoint: !namedOnly && Boolean(primary.baseUrl) });
    } catch (error) {
        return fail(
            error.code || "unknown_provider",
            `Role ${roleName} (model "${text}"): ${error.message}`,
            { model: text, provider: error.providerId || null }
        );
    }

    if (ref.providerId) {

        const entry = ProviderCatalog.findEntry(entries, ref.providerId);
        if (namedOnly && !ProviderCatalog.isEnabled(entry)) {
            return fail("provider_disabled", `Role ${roleName}: provider "${entry.id}" is disabled.`, {
                model: ref.model, provider: entry.id, provider_id: entry.id, provider_type: entry.type
            });
        }
        const baseUrl = trimSlash(entry.baseUrl || vendorBaseUrl(entry.type, entry));
        let apiKey;

        try {
            apiKey = ProviderCatalog.resolveApiKey(entry);
        } catch (error) {
            return fail("missing_secret", `Role ${roleName} (provider ${entry.id}): ${error.message}`, {
                model: ref.model,
                provider: entry.id,
                provider_id: entry.id,
                provider_type: entry.type
            });
        }

        if (!baseUrl) {
            return fail("no_endpoint", `Role ${roleName}: provider "${entry.id}" (${entry.type}) has no baseUrl.`, {
                model: ref.model,
                provider: entry.id,
                provider_id: entry.id,
                provider_type: entry.type
            });
        }

        return {
            model: ref.model,
            provider: entry.id,
            provider_id: entry.id,
            provider_type: entry.type,
            provider_source: "PROVIDERS",
            base_url: baseUrl,
            endpoint: chatEndpoint(entry.type, baseUrl),
            api_key: apiKey,
            headers: authHeaders(entry.type, apiKey)
        };
    }

    if (namedOnly) {
        return fail("unknown_provider", `Role ${roleName}: a model chain entry must name a configured provider.`, {
            model: ref.model, provider: null
        });
    }

    const type = String(settings.get("AGENT_PROVIDER") || "openai-compatible");

    if (!primary.baseUrl) {
        const known = entries.map(entry => entry.id);
        return fail(
            "no_endpoint",
            `No endpoint for role ${roleName}: model "${text}" names no provider and no endpoint is configured ` +
            `(AGENT_BASE_URL and ENDPOINT_${roleName}_BASE_URL are empty). ` +
            (known.length
                ? `Pick it as <provider>/${text} with one of: ${known.join(", ")}.`
                : "Add a provider in the LLM settings and pick the model from it."),
            { model: ref.model, provider: null, provider_type: type }
        );
    }

    const apiKey = settings.get(`ENDPOINT_${roleName}_API_KEY`) || settings.get("AGENT_API_KEY") || "";

    return {
        model: ref.model,
        provider: type,
        provider_type: type,
        provider_source: primary.source,
        base_url: primary.baseUrl,
        endpoint: chatEndpoint(type, primary.baseUrl),
        api_key: apiKey,
        headers: authHeaders(type, apiKey)
    };
}


/*
| The executor's refusal for a profile without a usable endpoint (an
| endpoint_error from resolveProvider, or no valid URL), or null. Code
| no_endpoint / unknown_provider / …, naming the role and the provider.
*/
function endpointRefusal(profile, role) {

    const roleName = role || "MAIN";
    let code = null;
    let message = null;
    let valid = false;

    try {
        valid = Boolean(new URL(String(profile.endpoint || "")).host);
    } catch {
        valid = false;
    }

    if (profile.endpoint_error) {
        code = profile.endpoint_error.code || "no_endpoint";
        message = profile.endpoint_error.message;
    } else if (!valid) {
        code = "no_endpoint";
        message = `No endpoint for role ${roleName} (provider ${profile.provider || "none"}, model ${profile.model}): ` +
            "pick the model from a provider in the LLM settings or set AGENT_BASE_URL.";
    }

    if (!code) return null;

    return Object.assign(new Error(message), {
        code,
        no_endpoint: code === "no_endpoint",
        retryable: false,
        role: roleName,
        provider: profile.provider || null
    });
}


module.exports = {
    endpointRefusal,
    resolveProvider,
    hasPrimaryEndpoint,
    primaryBaseUrl,
    chatEndpoint,
    authHeaders
};
