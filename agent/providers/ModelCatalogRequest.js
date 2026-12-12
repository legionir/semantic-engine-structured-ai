"use strict";

const { signRequest } = require("./AwsSigV4");

/* Build a provider model-list request from the already selected endpoint and credentials. */
function appendPath(baseUrl, suffix) {
    const url = new URL(baseUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
    url.hash = "";
    return url;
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


module.exports = { requestFor };
