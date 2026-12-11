"use strict";

/*
|--------------------------------------------------------------------------
| Provider on/off switch (LLM settings → Providers)
|--------------------------------------------------------------------------
|
|   POST /api/settings/providers/:id/enabled   { enabled: true | false }
|
| Flips the PROVIDERS entry's `enabled` flag and saves the setting, so
| every client reads the same state from the server. Nothing else about
| the entry changes: switching a provider off keeps its id, type, URL,
| key reference and tuning, and switching it back on restores it as it
| was. A disabled provider's models are left out of every model list
| (ProviderCatalog.isEnabled): the Home chat picker, the LLM settings
| pickers and /api/models. Admin only, like every settings write.
|
| Called in order by ServerImplementation; true once it has answered.
*/

const core = require("../../../agent");
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

const ROUTE = /^\/api\/settings\/providers\/([^/]+)\/enabled$/;


/* the raw PROVIDERS list with one entry's flag set; other fields are kept verbatim */
function withEnabled(raw, id, enabled) {

    const list = JSON.parse(String(raw || "").trim() || "[]");
    const entry = Array.isArray(list) ? list.find(item => item && item.id === id) : null;

    if (!entry) return null;

    if (enabled) delete entry.enabled;
    else entry.enabled = false;

    return list;
}


module.exports = async function ProviderRoutes(shared, request) {

    const { runtime } = shared;
    const { pathname, req, requireAdmin, res } = request;
    const match = ROUTE.exec(pathname);

    if (!match || req.method !== "POST") return false;

    if (requireAdmin()) return true;

    let id;

    try {
        id = decodeURIComponent(match[1]);
    } catch {
        sendJson(res, 400, { error: "the provider id is not valid" });
        return true;
    }

    try {
        const body = await readBody(req);

        if (!body || typeof body.enabled !== "boolean") {
            sendJson(res, 400, { error: "enabled must be true or false" });
            return true;
        }

        /* a broken PROVIDERS list is reported, never rewritten */
        core.ProviderCatalog.parse(runtime.settings.get("PROVIDERS"));

        const list = withEnabled(runtime.settings.get("PROVIDERS"), id, body.enabled);

        if (!list) {
            sendJson(res, 404, { error: `unknown provider "${id}"` });
            return true;
        }

        const value = JSON.stringify(list);
        core.ProviderCatalog.parse(value);
        runtime.settings.set("PROVIDERS", value);
        core.ModelCatalog.clearModelCatalogCache();

        const definition = runtime.settings.describe(runtime.settings.definitionOf("PROVIDERS"));

        runtime.events.emit("settings:changed", {
            key: "PROVIDERS",
            value: definition.value,
            source: definition.source
        });

        sendJson(res, 200, { provider: { id, enabled: body.enabled }, setting: definition });
    } catch (error) {
        sendJson(res, error.status || 400, { error: error.message });
    }

    return true;
};


module.exports.withEnabled = withEnabled;
