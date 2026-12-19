/*
|--------------------------------------------------------------------------|
| Providers section (plan phase 3, items 23–25)
|--------------------------------------------------------------------------|
|
| The LLM settings modal's Providers card: the PROVIDERS list with Add,
| Edit, Delete and Test, and the data the grouped model picker needs.
|
|   - Test asks GET /api/models?provider=<id> and shows a model count or
|     the error, never a key
|   - Delete is refused while a layer still points at the provider, and
|     the refusal names those layers
|   - a key is entered once and stored through PUT /api/secrets/<name>;
|     the setting keeps only the ${secret:NAME} reference, and the field
|     never shows a stored value ("set (NAME)" / "not set")
|   - layerPickerGroups() builds the picker's groups: one group per
|     enabled provider only — there is no default endpoint — so a chosen
|     model is saved as `id/model`; a disabled provider (enabled: false,
|     switched in the Providers card) has no group
|--------------------------------------------------------------------------|
*/

import { state, touch } from "./store.js";
import { apiFetch } from "./auth-transport.js";

const LAYER_MODEL_RE = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL$/;
const LAYER_CHAIN_RE = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL_CHAIN$/;
const LAYER_FALLBACK_RE = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_FALLBACKS$/;
export const ID_PATTERN = /^[a-z0-9_-]+$/;

/* G6-2: each provider's last Test — { ms, ok, at } — shown in the picker */
const providerTests = new Map();

export function recordProviderTest(id, result) {
    providerTests.set(id, { ...result, at: Date.now() });
}

export function providerTestOf(id) {
    return providerTests.get(id) || null;
}

const LAYER_LABELS = Object.freeze({
    MAIN: "Main",
    L1: "L1",
    L2: "L2",
    L3: "L3",
    SUMMARY: "Summary"
});


export function isLayerModelSetting(setting) {

    return Boolean(setting && LAYER_MODEL_RE.test(setting.key));
}


function layerLabel(key) {

    return LAYER_LABELS[key.match(LAYER_MODEL_RE)?.[1] || key.match(LAYER_FALLBACK_RE)?.[1] || key.match(LAYER_CHAIN_RE)?.[1]] || key;
}


/* the PROVIDERS value as it stands; a broken list is reported, not thrown */
export function parseProviders(setting) {

    const raw = String(setting?.value ?? "").trim();

    if (!raw) return { entries: [], error: null };

    try {
        const list = JSON.parse(raw);
        if (!Array.isArray(list)) return { entries: [], error: "PROVIDERS is not a JSON list" };
        return { entries: list.filter(entry => entry && typeof entry === "object" && !Array.isArray(entry)), error: null };
    } catch (error) {
        return { entries: [], error: `PROVIDERS is not valid JSON: ${error.message}` };
    }
}


/* a provider is on unless its entry says enabled: false (the server's
   ProviderCatalog.isEnabled): a disabled one offers no models anywhere */
export function providerEnabled(entry) {

    return Boolean(entry) && entry.enabled !== false;
}


/* a layer model shaped like `id/model` whose id names no PROVIDERS entry:
   the request would have nowhere to route, so the row warns instead of
   failing at send time */
export function unknownProviderRef(setting) {

    if (!isLayerModelSetting(setting)) return null;

    const value = String(setting.value || "").trim();
    const slash = value.indexOf("/");

    if (slash <= 0) return null;

    const prefix = value.slice(0, slash);
    const { entries } = parseProviders(state.settings.find(item => item.key === "PROVIDERS"));

    return entries.some(entry => entry.id === prefix) ? null : prefix;
}


/* the secret an entry's reference points at, or null when it has no key */
export function secretNameOf(entry) {

    const ref = String(entry?.apiKey || "");

    return ref.startsWith("${secret:") && ref.endsWith("}") ? ref.slice("${secret:".length, -1) : null;
}


const settingLabel = key => LAYER_LABELS[key.match(/^(?:ENDPOINT_)?(MAIN|L1|L2|L3|SUMMARY)(?:_|$)/)?.[1]] || key;


/* id → the layer labels still pointing at it (Delete is refused while non-empty) */
export function providersInUse(entries, settingsList) {

    const used = new Map();

    for (const setting of settingsList || []) {

        let label = null;

        if (LAYER_MODEL_RE.test(setting.key)) label = settingLabel(setting.key);
        else if (LAYER_CHAIN_RE.test(setting.key)) label = `${settingLabel(setting.key)} model routing`;
        else if (LAYER_FALLBACK_RE.test(setting.key)) label = `${settingLabel(setting.key)} fallbacks`;
        else continue;

        const value = String(setting.value || "");

        for (const entry of entries) {
            if (value.startsWith(`${entry.id}/`) || value.includes(`"${entry.id}/`)) {
                if (!used.has(entry.id)) used.set(entry.id, []);
                if (!used.get(entry.id).includes(label)) used.get(entry.id).push(label);
            }
        }
    }

    return used;
}


/* one provider's model list, cached; a settled load redraws an open picker.
   `refresh` skips this cache and the server's (?refresh=1). */
export function loadProviderModels(id, { refresh = false } = {}) {

    const now = Date.now();
    const cached = state.providerModels[id];

    if (cached && (cached.loading || (!refresh && cached.expiresAt && cached.expiresAt > now))) return;

    /* while a list loads, an earlier SUCCESSFUL list stays on screen; a
       failure never leaves an empty list looking like "no models" */
    const request = { models: cached?.models || [], error: null, errorKind: null, loading: true, expiresAt: 0, fetchedAt: cached?.fetchedAt || null };
    state.providerModels[id] = request;

    apiFetch(`/api/models?provider=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`)
        .then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (state.providerModels[id] !== request) return;
            if (!response.ok) throw Object.assign(new Error(payload.error || `HTTP ${response.status}`), { kind: payload.kind || null });
            if (!Array.isArray(payload.models)) throw Object.assign(new Error("the endpoint sent no model list"), { kind: "bad_response" });
            state.providerModels[id] = {
                models: payload.models,
                error: null,
                errorKind: null,
                loading: false,
                expiresAt: Date.now() + 60000,
                fetchedAt: payload.fetched_at || new Date().toISOString()
            };
        })
        .catch(error => {
            if (state.providerModels[id] !== request) return;
            state.providerModels[id] = {
                models: state.providerModels[id]?.models || [],
                error: error.message || "could not load models",
                errorKind: error.kind || null,
                loading: false,
                expiresAt: Date.now() + 10000,
                fetchedAt: state.providerModels[id]?.fetchedAt || null
            };
        })
        .then(() => touch("settings"));
}


/* the picker's Refresh: every provider list already shown is fetched
   again now, past the server's cache */
export function forgetProviderModels() {

    for (const id of Object.keys(state.providerModels || {})) {
        loadProviderModels(id, { refresh: true });
    }
}


/*
| The grouped picker's groups for one layer model: one group per PROVIDERS
| entry only — there is no default endpoint to fall back to. With no
| providers named the picker shows just the current value, so a saved
| value stays visible and clearable instead of offering a dead catalog.
*/
export function layerPickerGroups(setting, catalog) {

    if (!isLayerModelSetting(setting)) return null;

    /* a disabled provider has no group: its models are hidden from the picker */
    const entries = parseProviders(state.settings.find(item => item.key === "PROVIDERS")).entries.filter(providerEnabled);
    const current = String(setting.value || "");

    if (entries.length === 0) {
        return current
            ? [{ name: "current", prefix: "", models: [current] }]
            : [];
    }

    const groups = [];

    for (const entry of entries) {

        const list = state.providerModels[entry.id];

        if (!list || (!list.loading && (!list.expiresAt || list.expiresAt < Date.now()))) {
            loadProviderModels(entry.id);
        }

        /* the group says how its list stands: loading, failed (and why), or loaded */
        groups.push({
            name: entry.id,
            prefix: entry.id,
            models: list ? [...list.models] : [],
            loading: !list || Boolean(list.loading),
            error: list?.error || null,
            errorKind: list?.errorKind || null,
            test: providerTests.get(entry.id) || null
        });
    }

    /* the value in effect always has a home in its own group; a bare
       value (no provider) is never filed under a guessed provider */
    const slash = current.indexOf("/");

    if (slash > 0) {
        const group = groups.find(item => item.prefix === current.slice(0, slash));
        const model = current.slice(slash + 1);
        if (group && model && !group.models.includes(model)) group.models.unshift(model);
    }

    return groups;
}
