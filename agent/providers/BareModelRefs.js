"use strict";

/*
|--------------------------------------------------------------------------|
| Bare model values in saved settings (PROV-1)
|--------------------------------------------------------------------------|
|
| Before PR #61 a picker had a virtual "default" provider group with an
| empty prefix, so a provider's model could be saved without its
| provider: "openrouter_p/stealth/tinsel-alpha" for the "unified"
| provider's model of that name. Its first segment is then read as a
| provider id and every request of that role fails with
| `unknown provider id "openrouter_p"`.
|
| A value is BARE when it names no PROVIDERS entry and cannot run on an
| endpoint the operator set explicitly for that role:
|   - "id/model" whose id is not a PROVIDERS entry ("default/x" too), or
|   - a plain "model" while the role has no explicit endpoint
|     (ENDPOINT_<ROLE>_BASE_URL, AGENT_BASE_URL or a vendor AGENT_PROVIDER).
| A plain model on an explicit endpoint, and an OpenRouter-style slashed
| name on an explicit endpoint with an empty catalog, are the operator's
| explicit choice (ProviderResolution) and are not touched.
|
| The settings covered: ENDPOINT_<ROLE>_MODEL, the string refs in
| ENDPOINT_<ROLE>_FALLBACKS and the model of each AGENT_OVERRIDES entry.
|
|   assertNoBareModels(key, value, settings)   the save check (400 naming the key)
|   migrateBareModelSettings({ settings })     the load migration: a bare
|       value exactly one provider lists becomes "provider/model"; an
|       ambiguous or unknown one is cleared (never guessed). While a
|       provider's list cannot be loaded nothing is decided for a value
|       that list could own: it is kept and checked on the next start.
| There is no default provider: nothing here picks one.
|--------------------------------------------------------------------------|
*/

const ProviderCatalog = require("./ProviderCatalog");
const { hasPrimaryEndpoint } = require("./ProviderResolution");
const { listModelsDetailed } = require("./ModelCatalog");
const { logs: runtimeLogs } = require("../runtime/LogStore");

const ROLE_KEY = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_(MODEL|FALLBACKS)$/;
const OVERRIDES = "AGENT_OVERRIDES";


function configError(message) {

    return Object.assign(new Error(message), { status: 400 });
}


/* is this one of the settings whose model values must name a provider? */
function coversKey(key) {

    return key === OVERRIDES || ROLE_KEY.test(String(key));
}


/*
| The model name a bare value stands for ("default/x" → "x"), or null
| when the value names a provider, runs on an explicit endpoint, or is
| no model at all ("" / "auto-switch").
*/
function bareModelOf(value, entries, primaryEndpoint) {

    const text = String(value || "").trim();

    if (!text || text === "auto-switch") return null;

    let ref;

    try {
        ref = ProviderCatalog.resolveRef(text, entries, { primaryEndpoint });
    } catch (error) {
        if (error.code !== "unknown_provider") throw error;
        return text.startsWith("default/") ? text.slice("default/".length) : text;
    }

    if (ref.providerId) return null;

    return primaryEndpoint ? null : text;
}


/* every model value a setting holds: [{ at, value, set(newValue|null) }] */
function modelSlots(key, raw) {

    const text = String(raw === undefined || raw === null ? "" : raw).trim();

    if (!text) return { slots: [], write: () => "" };

    const role = ROLE_KEY.exec(key);

    if (role && role[2] === "MODEL") {
        let current = text;
        return {
            role: role[1],
            slots: [{ at: key, value: text, set: next => { current = next || ""; } }],
            write: () => current
        };
    }

    let parsed;

    try {
        parsed = JSON.parse(text);
    } catch {
        return { slots: [], write: () => text };
    }

    if (role) {
        if (!Array.isArray(parsed)) return { slots: [], write: () => text };
        const removed = new Set();
        const slots = parsed
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => typeof item === "string")
            .map(({ item, index }) => ({
                at: `${key}[${index}]`,
                value: item,
                set: next => { if (next) parsed[index] = next; else removed.add(index); }
            }));
        return {
            role: role[1],
            slots,
            write: () => {
                const list = parsed.filter((_, index) => !removed.has(index));
                return list.length ? JSON.stringify(list) : "";
            }
        };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { slots: [], write: () => text };

    const slots = Object.entries(parsed)
        .filter(([, entry]) => entry && typeof entry === "object" && typeof entry.model === "string")
        .map(([name, entry]) => ({
            at: `${key}[${name}].model`,
            value: entry.model,
            set: next => {
                if (next) entry.model = next;
                else {
                    delete entry.model;
                    if (Object.keys(entry).length === 0) delete parsed[name];
                }
            }
        }));

    return {
        role: null,
        slots,
        write: () => (Object.keys(parsed).length ? JSON.stringify(parsed) : "")
    };
}


function knownProviders(entries) {

    const ids = entries.map(entry => entry.id).join(", ");

    return ids ? `PROVIDERS has: ${ids}` : "PROVIDERS is empty — add the provider in the LLM settings first";
}


/* the save check: a bare value never reaches these settings */
function assertNoBareModels(key, value, settings) {

    if (!coversKey(key)) return;

    const entries = ProviderCatalog.parse(settings.get("PROVIDERS"));
    const { role, slots } = modelSlots(key, value);
    const primaryEndpoint = hasPrimaryEndpoint(settings, role);

    for (const slot of slots) {

        const bare = bareModelOf(slot.value, entries, primaryEndpoint);

        if (bare === null) continue;

        throw configError(
            `${slot.at}: "${String(slot.value).trim()}" does not name a provider. ` +
            `Save it as <provider>/<model> with a PROVIDERS id (${knownProviders(entries)}).`
        );
    }
}


const warned = new Set();


function warnOnce(logs, key, message, details) {

    const id = `${key}|${message}`;

    if (warned.has(id)) return;

    warned.add(id);

    if (logs && typeof logs.record === "function") logs.record("warn", "settings", message, details);
}


/* one PROVIDERS entry's model list, fetched through ModelCatalog (its cache) */
function defaultLister(settings) {

    return async id => (await listModelsDetailed({ provider: id, settingsStore: settings })).models;
}


/*
| The load migration. Only saved values (source "override") are
| rewritten: an environment value is the operator's file, not ours.
| Returns [{ key, at, from, to, outcome }] (outcome: qualified, cleared
| with reason ambiguous|unknown, or deferred).
*/
async function migrateBareModelSettings({ settings, listModels = null, logs = null } = {}) {

    if (!settings || typeof settings.get !== "function" || typeof settings.sourceOf !== "function") return [];

    const log = logs || runtimeLogs;
    let entries;

    try {
        entries = ProviderCatalog.parse(settings.get("PROVIDERS"));
    } catch {
        return [];
    }

    const keys = [OVERRIDES, ...["MAIN", "L1", "L2", "L3", "SUMMARY"].flatMap(role => [`ENDPOINT_${role}_MODEL`, `ENDPOINT_${role}_FALLBACKS`])];
    const pending = [];

    for (const key of keys) {

        if (settings.sourceOf(key) !== "override") continue;

        const raw = settings.get(key);
        const shape = modelSlots(key, raw);
        const primaryEndpoint = hasPrimaryEndpoint(settings, shape.role);
        const bare = shape.slots
            .map(slot => ({ slot, name: bareModelOf(slot.value, entries, primaryEndpoint) }))
            .filter(item => item.name !== null);

        if (bare.length) pending.push({ key, raw, shape, bare });
    }

    if (!pending.length) return [];

    const lister = listModels || defaultLister(settings);
    const listings = await Promise.all(entries.map(async entry => {
        try {
            const models = await lister(entry.id);
            return { id: entry.id, models: Array.isArray(models) ? models : [] };
        } catch {
            return { id: entry.id, models: null };
        }
    }));
    const incomplete = listings.some(listing => listing.models === null);
    const report = [];

    for (const { key, raw, shape, bare } of pending) {

        /* a value saved while the lists loaded is the newer choice */
        if (settings.get(key) !== raw || settings.sourceOf(key) !== "override") continue;

        let changed = false;

        for (const { slot, name } of bare) {

            const from = String(slot.value).trim();
            const owners = listings.filter(listing => listing.models && listing.models.includes(name));
            let to = null;
            let outcome;

            if (owners.length > 1) outcome = "ambiguous";
            else if (incomplete) outcome = "deferred";
            else if (owners.length === 1) { outcome = "qualified"; to = `${owners[0].id}/${name}`; }
            else outcome = "unknown";

            report.push({ key, at: slot.at, from, to, outcome });

            if (outcome === "deferred") {
                warnOnce(log, slot.at, `${slot.at}: "${from}" names no provider and a provider's model list could not be loaded; it is kept and checked again on the next start`, { key, from });
                continue;
            }

            slot.set(to);
            changed = true;

            warnOnce(log, slot.at, outcome === "qualified"
                ? `${slot.at}: "${from}" named no provider; migrated to "${to}" (the only provider that lists it)`
                : `${slot.at}: "${from}" names no provider and ${outcome === "ambiguous"
                    ? `several providers list it (${owners.map(owner => `${owner.id}/${name}`).join(", ")})`
                    : "no provider lists it"}; cleared — choose the model again`,
            { key, from, to, outcome });
        }

        if (!changed) continue;

        const next = shape.write();

        if (next) settings.set(key, next);
        else settings.reset(key);
    }

    return report;
}


module.exports = {
    assertNoBareModels,
    migrateBareModelSettings
};
