"use strict";

/*
|--------------------------------------------------------------------------|
| One doctor line per PROVIDERS entry (plan phase 2, item 28)
|--------------------------------------------------------------------------|
|
| Each named provider is probed with one GET of its model list, like the
| primary endpoint check: unreachable or a refused key fails, an answered
| endpoint is ok. No line, detail or hint ever contains a key: the entry
| holds a ${secret:NAME} reference and only its name may be shown.
|--------------------------------------------------------------------------|
*/

const ModelCatalog = require("../providers/ModelCatalog");
const ProviderCatalog = require("../providers/ProviderCatalog");


function check(name, status, detail, hint) {

    return { name, status, detail, ...(hint ? { hint } : {}) };
}


function originOf(url) {

    try {
        return new URL(String(url)).origin;
    } catch {
        return String(url);
    }
}


/* the entry's own region/api-version over the global settings */
function entryStore(settings, entry) {

    return {
        get: key => {
            if (key === "AGENT_PROVIDER_REGION" && entry.region) return entry.region;
            if (key === "AZURE_OPENAI_API_VERSION" && entry.apiVersion) return entry.apiVersion;
            return settings.get(key);
        }
    };
}


async function providerChecks(settings, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {

    let entries;

    try {
        entries = ProviderCatalog.parse(settings.get("PROVIDERS"));
    } catch (error) {
        return [check("providers", "fail", error.message, "correct PROVIDERS in the console's LLM settings")];
    }

    if (!entries.length) return [];

    const hint = "correct the entry in the console's LLM settings";
    const out = [];

    for (const entry of entries) {

        const name = `provider ${entry.id}`;
        const label = `${entry.id} (${entry.type}) at ${originOf(entry.baseUrl)}`;

        let request;

        try {
            const apiKey = ProviderCatalog.resolveApiKey(entry);
            request = ModelCatalog.requestFor({
                provider: entry.type,
                baseUrl: entry.baseUrl,
                apiKey,
                store: entryStore(settings, entry)
            });
        } catch (error) {
            out.push(check(name, "fail", `${entry.id}: ${error.message}`, hint));
            continue;
        }

        try {

            const response = await fetchImpl(request.url, {
                headers: request.headers,
                signal: AbortSignal.timeout(timeoutMs)
            });

            if (response.status === 401 || response.status === 403) {
                out.push(check(name, "fail", `${label} refused the API key (${response.status})`, "set the entry's apiKey to the right ${secret:NAME} and store that secret"));
                continue;
            }

            if (!response.ok) {
                out.push(check(name, "fail", `${label} answered ${response.status}`, hint));
                continue;
            }

            let payload = null;
            try {
                payload = await response.json();
            } catch {
                /* an answer that is not JSON still proves the endpoint is up */
            }

            const names = ModelCatalog.modelNames(payload);

            out.push(check(name, "ok", `${label} answered${names.length ? `; ${names.length} model(s)` : ""}`));

        } catch (error) {
            const reason =
                error && error.name === "TimeoutError"
                    ? `no reply in ${timeoutMs / 1000} s`
                    : (error.cause && (error.cause.code || (error.cause.errors && error.cause.errors[0] && error.cause.errors[0].code))) ||
                      (error && error.message) ||
                      "unknown error";

            out.push(check(name, "fail", `${label} did not answer (${reason})`, "start the model server or correct the entry's baseUrl"));
        }
    }

    return out;
}


module.exports = { providerChecks };
