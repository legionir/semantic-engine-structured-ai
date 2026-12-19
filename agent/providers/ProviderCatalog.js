"use strict";

/*
|--------------------------------------------------------------------------|
| PROVIDERS catalog and Provider/Model references (plan phase 2)
|--------------------------------------------------------------------------|
|
| PROVIDERS is a JSON list of named endpoints the layers may point at:
|
|   [{"id":"p-anthropic","type":"anthropic","baseUrl":"https://api.anthropic.com",
|     "apiKey":"${secret:ANTHROPIC_KEY}"}, ...]
|
|   id        unique, [a-z0-9_-], never "/" and never "default"
|   type      an adapter name from ProviderRegistry
|   baseUrl   the endpoint (http/https)
|   apiKey    only a ${secret:NAME} reference (or empty); the value lives
|             in the SecretStore and no route returns it
|   region / apiVersion   optional, for bedrock / azure-openai
|   maxTokens       optional: this endpoint's output ceiling; a request
|                   never asks for more (RT-04: a model with a smaller
|                   output limit than MAX_RESPONSE_TOKENS)
|   idleTimeoutMs   optional: MODEL_IDLE_TIMEOUT_MS for this endpoint only
|   streamUsage     optional "on" | "off" | "auto" (default): send
|                   stream_options.include_usage on a streamed request;
|                   auto sends it to hosts known to accept it (RT-17)
|   enabled         optional, default true: false hides the provider's
|                   models from every model list and picker (Home chat,
|                   LLM settings, role pickers) while its config stays
|
| A layer's model may be a "Provider/Model" reference: split on the FIRST
| slash, so "p3/qwen/qwen-2.5" is provider "p3" + model "qwen/qwen-2.5".
| There is no virtual "default" provider: an explicit provider is the
| only source of truth. A bare model (no slash) names no provider
| (providerId null) and can only run on an endpoint the operator set
| explicitly (AGENT_BASE_URL / ENDPOINT_<ROLE>_BASE_URL); "default/x" is
| an error, and so is a prefix PROVIDERS does not know. Only when
| PROVIDERS is empty AND the caller says an explicit primary endpoint is
| set does a slashed name stay whole as that endpoint's model
| (OpenRouter-style ids such as "qwen/qwen-2.5").
| The legacy "provider:model" short form is ProviderConfig.parseShort.
|--------------------------------------------------------------------------|
*/

const LayerModelChain = require("../config/LayerModelChain");
const { providerNames } = require("./ProviderRegistry");
const { bindingFor, isReserved } = require("./ProviderCredential");
const sharedKeys = new WeakSet();
const quarantinedKeys = new WeakSet();

const ID_PATTERN = /^[a-z0-9_-]+$/;
const SECRET_REF = /^\$\{secret:[A-Za-z_][A-Za-z0-9_]*\}$/;
const STREAM_USAGE = ["on", "off", "auto"];

/*
| Hosts whose OpenAI-compatible streaming accepts
| stream_options.include_usage, so streamUsage "auto" sends it there.
| Anything else gets it only with streamUsage "on"; an endpoint that
| refuses it anyway is learned and dropped by RequestCompatibility.
*/
const STREAM_USAGE_HOSTS = [
    "api.openai.com",
    "openrouter.ai",
    "api.deepseek.com",
    "api.together.xyz",
    "api.groq.com",
    "api.fireworks.ai",
    "api.mistral.ai",
    "api.x.ai",
    "generativelanguage.googleapis.com"
];


/* streamUsage "on" | "off" | "auto" -> true | false | undefined (adapter default) */
function streamUsageFor(entry) {

    if (entry.streamUsage === "on") return true;
    if (entry.streamUsage === "off") return false;

    let host = "";

    try {
        host = new URL(entry.baseUrl).hostname.toLowerCase();
    } catch {
        return undefined;
    }

    return STREAM_USAGE_HOSTS.some(known => host === known || host.endsWith(`.${known}`)) ? true : undefined;
}


function configError(message, status = 400) {

    return Object.assign(new Error(message), { status });
}


/* the raw PROVIDERS list, validated; [] when unset */
function parse(raw) {

    const text = raw === undefined || raw === null ? "" : String(raw).trim();

    if (!text) return [];

    let list;

    try {
        list = JSON.parse(text);
    } catch (error) {
        throw configError(`PROVIDERS is not valid JSON: ${error.message}`);
    }

    if (!Array.isArray(list)) {
        throw configError("PROVIDERS must be a JSON list of provider entries");
    }

    const seen = new Set();

    const entries = list.map((entry, index) => validate(entry, index, seen));
    const byKey = new Map();
    const quarantined = new Set();
    for (const entry of entries) {
        if (entry.keyQuarantined === true && entry.apiKey) quarantined.add(entry.apiKey);
    }
    for (const entry of entries) {
        if (!entry.apiKey) continue;
        if (quarantined.has(entry.apiKey)) quarantinedKeys.add(entry);
        const prior = byKey.get(entry.apiKey);
        if (prior) {
            sharedKeys.add(prior);
            sharedKeys.add(entry);
        } else byKey.set(entry.apiKey, entry);
    }
    return entries;
}


function validate(entry, index, seen) {

    const at = `PROVIDERS entry ${index + 1}`;

    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw configError(`${at} must be an object {id, type, baseUrl, apiKey}`);
    }

    const { id, type, baseUrl, apiKey, region, apiVersion, maxTokens, idleTimeoutMs, streamUsage, enabled } = entry;

    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
        throw configError(`${at}: id must match [a-z0-9_-] and contain no "/"`);
    }

    if (id === "default") {
        throw configError(`${at}: "default" is reserved for the primary endpoint`);
    }

    if (seen.has(id)) {
        throw configError(`${at}: duplicate id "${id}"`);
    }

    seen.add(id);

    if (typeof type !== "string" || !providerNames().includes(type)) {
        throw configError(`${at} ("${id}"): type must be one of ${providerNames().join(", ")}`);
    }

    if (typeof baseUrl !== "string" || !baseUrl.trim()) {
        throw configError(`${at} ("${id}"): baseUrl is required`);
    }

    try {
        const url = new URL(baseUrl.trim());
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("scheme");
    } catch {
        throw configError(`${at} ("${id}"): baseUrl must be an http(s) URL`);
    }

    if (apiKey !== undefined && apiKey !== null && String(apiKey) !== "") {
        if (typeof apiKey !== "string" || !SECRET_REF.test(apiKey)) {
            throw configError(`${at} ("${id}"): apiKey must be \${secret:NAME}, never a raw key`);
        }
    }

    for (const [name, value] of [["region", region], ["apiVersion", apiVersion]]) {
        if (value !== undefined && value !== null && value !== "" && typeof value !== "string") {
            throw configError(`${at} ("${id}"): ${name} must be a string`);
        }
    }

    for (const [name, value] of [["maxTokens", maxTokens], ["idleTimeoutMs", idleTimeoutMs]]) {
        if (value !== undefined && value !== null && !(Number.isInteger(value) && value > 0)) {
            throw configError(`${at} ("${id}"): ${name} must be a positive whole number`);
        }
    }

    if (streamUsage !== undefined && streamUsage !== null && !STREAM_USAGE.includes(streamUsage)) {
        throw configError(`${at} ("${id}"): streamUsage must be one of ${STREAM_USAGE.join(", ")}`);
    }

    if (enabled !== undefined && enabled !== null && typeof enabled !== "boolean") {
        throw configError(`${at} ("${id}"): enabled must be true or false`);
    }

    return {
        id,
        type,
        baseUrl: baseUrl.trim(),
        apiKey: typeof apiKey === "string" ? apiKey : "",
        ...(region ? { region: String(region) } : {}),
        ...(apiVersion ? { apiVersion: String(apiVersion) } : {}),
        ...(maxTokens ? { maxTokens } : {}),
        ...(idleTimeoutMs ? { idleTimeoutMs } : {}),
        ...(streamUsage ? { streamUsage } : {}),
        ...(enabled === false ? { enabled: false } : {}),
        ...(entry.keyQuarantined === true ? { keyQuarantined: true } : {})
    };
}


/* a provider is on unless its entry says enabled: false */
function isEnabled(entry) {

    return Boolean(entry) && entry.enabled !== false;
}


/* the error a model list of a switched-off provider answers with */
function disabledError(id) {

    return Object.assign(
        new Error(`provider "${id}" is disabled: enable it in LLM settings → Providers to list its models`),
        { status: 409, code: "provider_disabled", kind: "disabled" }
    );
}


/* the entry's id, or null */
function findEntry(entries, id) {

    return (entries || []).find(entry => entry.id === String(id)) || null;
}


/*
| "p3/qwen/qwen-2.5" -> { providerId: "p3", model: "qwen/qwen-2.5" };
| "gpt-4o" -> { providerId: null, model: "gpt-4o" } (no provider named).
| "default/x" and an unknown prefix throw a clear error (code
| unknown_provider). options.primaryEndpoint: an explicit primary
| endpoint exists, so with an EMPTY catalog a slashed name is kept whole
| as that endpoint's model instead of being refused.
*/
function resolveRef(value, entries, { primaryEndpoint = false } = {}) {

    const text = String(value || "").trim();

    if (!text) return null;

    const slash = text.indexOf("/");

    if (slash <= 0) return { providerId: null, model: text };

    const prefix = text.slice(0, slash);
    const model = text.slice(slash + 1);
    const list = entries || [];
    const known = list.map(entry => entry.id).join(", ");

    if (prefix === "default") {
        throw Object.assign(configError(
            `"${text}": there is no "default" provider; name a PROVIDERS entry ` +
            `(${known ? `PROVIDERS has: ${known}` : "PROVIDERS is empty"}) or use a bare model on AGENT_BASE_URL`
        ), { code: "unknown_provider", providerId: prefix });
    }

    if (findEntry(list, prefix)) return { providerId: prefix, model };

    if (list.length === 0 && primaryEndpoint) {
        return { providerId: null, model: text };
    }

    throw Object.assign(configError(
        `unknown provider id "${prefix}" in "${text}"; ` +
        (known ? `PROVIDERS has: ${known}` : "PROVIDERS is empty — add the provider in the LLM settings")
    ), { code: "unknown_provider", providerId: prefix });
}


/* the entry's API key from the SecretStore; never echoed by any route */
function resolveApiKey(entry) {

    if (sharedKeys.has(entry) || quarantinedKeys.has(entry) || entry.keyQuarantined === true) {
        throw configError(`PROVIDERS entry "${entry.id}" shares a key reference; explicitly replace or clear it.`);
    }

    const raw = String(entry.apiKey || "").trim();

    if (!raw) return undefined;

    const name = raw.slice("${secret:".length, -1);

    let value;

    try {
        const store = require("../secrets/SecretStore");
        value = isReserved(name) ? store.resolveProviderKey(name, bindingFor(entry)) : store.resolve(name);
    } catch {
        value = undefined;
    }

    if (typeof value !== "string" || value === "") {
        throw configError(`PROVIDERS entry "${entry.id}": secret "${name}" is not set`);
    }

    return value;
}


/*
| The raw spec for ProviderConfig.inherit: the adapter, its endpoint and
| key, and the vendor fields the adapter reads. The caller inherits it
| against the primary (a layer) or the role's main spec (a fallback).
*/
function rawSpecFor(entry, model, store, temperature) {

    if (!model) {
        throw configError(`PROVIDERS entry "${entry.id}" needs a model in its Provider/Model reference`);
    }

    const spec = { provider: entry.type, model, fromProvider: true };

    if (entry.baseUrl) spec.baseUrl = entry.baseUrl;

    const apiKey = resolveApiKey(entry);
    if (apiKey) spec.apiKey = apiKey;

    if (entry.region) spec.region = entry.region;
    if (entry.apiVersion) spec.apiVersion = entry.apiVersion;
    if (entry.maxTokens) spec.maxTokens = entry.maxTokens;
    if (entry.idleTimeoutMs) spec.idleTimeoutMs = entry.idleTimeoutMs;

    const streamUsage = streamUsageFor(entry);
    if (streamUsage !== undefined) spec.streamUsage = streamUsage;

    if (entry.type === "bedrock") {
        const accessKeyId = store && typeof store.get === "function" ? store.get("BEDROCK_ACCESS_KEY_ID") : undefined;

        if (accessKeyId) {
            spec.accessKeyId = accessKeyId;
            spec.secretAccessKey = store.get("BEDROCK_SECRET_ACCESS_KEY");
            spec.sessionToken = store.get("BEDROCK_SESSION_TOKEN") || undefined;
        }
    }

    if (temperature !== undefined && Number.isFinite(Number(temperature))) {
        spec.temperature = Number(temperature);
    }

    return spec;
}


function validateModelChain(store, key, raw) {
    const refs = LayerModelChain.parse(raw, key);
    if (!refs.length) return;
    const entries = parse(store.get("PROVIDERS"));
    for (const [index, ref] of refs.entries()) {
        const id = ref.slice(0, ref.indexOf("/"));
        if (!isEnabled(findEntry(entries, id))) {
            throw configError(`${key}: Model ${index + 1} must use an enabled provider from LLM Settings.`);
        }
    }
}

/* ENDPOINT_<ROLE>_FALLBACKS: a JSON list, validated on save and on use */
function parseRoleFallbacks(role, raw) {

    const text = raw === undefined || raw === null ? "" : String(raw).trim();

    if (!text) return [];

    let list;

    try {
        list = JSON.parse(text);
    } catch (error) {
        throw configError(`ENDPOINT_${role}_FALLBACKS is not valid JSON: ${error.message}`);
    }

    if (!Array.isArray(list)) {
        throw configError(`ENDPOINT_${role}_FALLBACKS must be a JSON list of provider specs`);
    }

    return list;
}


module.exports = {
    parse,
    bindingFor,
    findEntry,
    isEnabled,
    disabledError,
    resolveRef,
    resolveApiKey,
    rawSpecFor,
    streamUsageFor,
    parseRoleFallbacks,
    validateModelChain
};
