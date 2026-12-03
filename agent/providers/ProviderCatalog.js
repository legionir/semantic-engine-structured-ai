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
|
| A layer's model may be a "Provider/Model" reference: split on the FIRST
| slash, so "p3/qwen/qwen-2.5" is provider "p3" + model "qwen/qwen-2.5".
| Without a prefix the provider is "default" (the primary endpoint).
| With PROVIDERS configured an unknown prefix is a clear error; without
| any PROVIDERS a slash stays part of the model name (back-compat).
| The legacy "provider:model" short form is ProviderConfig.parseShort.
|--------------------------------------------------------------------------|
*/

const { providerNames } = require("./ProviderRegistry");

const ID_PATTERN = /^[a-z0-9_-]+$/;
const SECRET_REF = /^\$\{secret:[A-Za-z_][A-Za-z0-9_]*\}$/;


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

    return list.map((entry, index) => validate(entry, index, seen));
}


function validate(entry, index, seen) {

    const at = `PROVIDERS entry ${index + 1}`;

    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw configError(`${at} must be an object {id, type, baseUrl, apiKey}`);
    }

    const { id, type, baseUrl, apiKey, region, apiVersion } = entry;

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

    return {
        id,
        type,
        baseUrl: baseUrl.trim(),
        apiKey: typeof apiKey === "string" ? apiKey : "",
        ...(region ? { region: String(region) } : {}),
        ...(apiVersion ? { apiVersion: String(apiVersion) } : {})
    };
}


/* the entry's id, or null */
function findEntry(entries, id) {

    return (entries || []).find(entry => entry.id === String(id)) || null;
}


/*
| "p3/qwen/qwen-2.5" -> { providerId: "p3", model: "qwen/qwen-2.5" };
| a model without a prefix resolves to provider "default" (the primary).
| With PROVIDERS configured an unknown prefix is a clear error; without
| any entries a slash stays part of the model name.
*/
function resolveRef(value, entries) {

    const text = String(value || "").trim();

    if (!text) return null;

    const slash = text.indexOf("/");

    if (slash <= 0) return { providerId: "default", model: text };

    const prefix = text.slice(0, slash);
    const model = text.slice(slash + 1);

    if (prefix === "default") return { providerId: "default", model };

    if (findEntry(entries, prefix)) return { providerId: prefix, model };

    if ((entries || []).length > 0) {
        const known = entries.map(entry => entry.id).join(", ");
        throw configError(`unknown provider id "${prefix}" in "${text}"; PROVIDERS has: ${known}`);
    }

    return { providerId: "default", model: text };
}


/* the model part of ENDPOINT_<ROLE>_MODEL, whatever it points at */
function resolveModel(store, value) {

    const text = String(value || "").trim();

    if (!text) return "";

    return resolveRef(text, parse(store && store.get("PROVIDERS"))).model;
}


/* the entry's API key from the SecretStore; never echoed by any route */
function resolveApiKey(entry) {

    const raw = String(entry.apiKey || "").trim();

    if (!raw) return undefined;

    const name = raw.slice("${secret:".length, -1);

    let value;

    try {
        value = require("../secrets/SecretStore").resolve(name);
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

    const spec = { provider: entry.type, model };

    if (entry.baseUrl) spec.baseUrl = entry.baseUrl;

    const apiKey = resolveApiKey(entry);
    if (apiKey) spec.apiKey = apiKey;

    if (entry.region) spec.region = entry.region;
    if (entry.apiVersion) spec.apiVersion = entry.apiVersion;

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
    findEntry,
    resolveRef,
    resolveModel,
    resolveApiKey,
    rawSpecFor,
    parseRoleFallbacks
};
