/*
|--------------------------------------------------------------------------
| Home chat: the saved model choice against the provider groups
|--------------------------------------------------------------------------
|
| The picker's value is "<provider prefix>/<model name>". Before PR #61
| the picker had a "default" group with an empty prefix, so a model of a
| real provider could be saved bare: "openrouter_p/stealth/tinsel-alpha"
| for the "unified" provider's model of that name. Sent as is, its first
| segment is read as a provider id and the request fails.
|
| checkModelChoice() looks a saved value up in the loaded groups:
|   - listed as is                         → ok
|   - its prefix is a known provider       → kept (that provider simply
|                                            no longer lists it): stray
|   - otherwise, exactly one group lists it as a model name, and every
|     group loaded                         → migrated to prefix/name
|   - several groups list it               → stray, "ambiguous"
|   - none does (or a group failed to load,
|     so the match cannot be proved unique) → stray, "unknown"
|--------------------------------------------------------------------------
*/

/* a row's saved value: always `prefix/name` — a group without a provider
   prefix offers nothing (PROV-1: the picker never emits a bare value) */
export function modelValue(group, name) {

    return group && group.prefix ? `${group.prefix}/${name}` : null;
}


export function checkModelChoice(value, groups) {

    const text = typeof value === "string" ? value.trim() : "";
    const list = Array.isArray(groups) ? groups : [];

    if (!text) return { value: "", status: "ok" };

    const loaded = list.filter(group => group.prefix && (group.models || []).length > 0);

    if (loaded.some(group => group.models.some(name => modelValue(group, name) === text))) {
        return { value: text, status: "ok" };
    }

    const slash = text.indexOf("/");
    const prefix = slash > 0 ? text.slice(0, slash) : "";

    if (prefix && list.some(group => group.prefix === prefix)) {
        return { value: text, status: "stray", reason: "unlisted", provider: prefix };
    }

    const owners = loaded.filter(group => group.models.includes(text));

    if (owners.length > 1) {
        return { value: text, status: "stray", reason: "ambiguous", candidates: owners.map(group => modelValue(group, text)) };
    }

    const everyGroupLoaded = loaded.length === list.filter(group => group.prefix).length;

    if (owners.length === 1 && everyGroupLoaded) {
        return { value: modelValue(owners[0], text), status: "migrated", from: text };
    }

    return { value: text, status: "stray", reason: "unknown" };
}


/* the stray option's label: never identical to a listed option's */
export function strayLabel(check) {

    const name = check.value;

    if (check.reason === "ambiguous") {
        return `⚠ ${name} (in several providers: choose one below)`;
    }

    if (check.reason === "unlisted") {
        return `⚠ ${name} (not listed by ${check.provider})`;
    }

    return `⚠ ${name} (not in any provider)`;
}


/*
| The picker's groups from /api/chats/models (C3-3): never throws. A whole
| request that fails comes back as `error` ({ message, kind }) so the sheet
| can say so with a Retry instead of an empty list; a single provider's
| failure stays on its own group (group.error, group.error_kind).
*/
export async function fetchModelGroups(api, { refresh = false } = {}) {

    try {
        const { groups } = await api(`/api/chats/models${refresh ? "?refresh=1" : ""}`);
        return { groups: Array.isArray(groups) ? groups : [], error: null };
    } catch (error) {
        const kind = error.status === 401 || error.status === 403 ? "auth" : error.status ? "upstream" : "unreachable";
        return { groups: null, error: { message: String(error.message || "request failed"), kind } };
    }
}
