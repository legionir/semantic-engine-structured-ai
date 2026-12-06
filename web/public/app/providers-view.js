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
|     provider only — there is no default endpoint — so a chosen model is
|     saved as `id/model`
|--------------------------------------------------------------------------|
*/

import { html, h, render } from "./dom.js";
import { state, touch } from "./store.js";
import { apiFetch } from "./auth-transport.js";
import { confirmDialog } from "./operator-api.js";
import { showToast } from "../ui/toast.js";

const LAYER_MODEL_RE = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL$/;
const LAYER_FALLBACK_RE = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_FALLBACKS$/;
const ID_PATTERN = /^[a-z0-9_-]+$/;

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

    return LAYER_LABELS[key.match(LAYER_MODEL_RE)?.[1] || key.match(LAYER_FALLBACK_RE)?.[1]] || key;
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
    state.providerModels[id] = { models: cached?.models || [], error: null, loading: true, expiresAt: 0, fetchedAt: cached?.fetchedAt || null };

    apiFetch(`/api/models?provider=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`)
        .then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
            if (!Array.isArray(payload.models)) throw new Error("the endpoint sent no model list");
            state.providerModels[id] = {
                models: payload.models,
                error: null,
                loading: false,
                expiresAt: Date.now() + 60000,
                fetchedAt: payload.fetched_at || new Date().toISOString()
            };
        })
        .catch(error => {
            state.providerModels[id] = {
                models: state.providerModels[id]?.models || [],
                error: error.message || "could not load models",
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

    const { entries } = parseProviders(state.settings.find(item => item.key === "PROVIDERS"));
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

        groups.push({ name: entry.id, prefix: entry.id, models: list ? [...list.models] : [] });
    }

    /* the value in effect always has a home in its own group */
    const slash = current.indexOf("/");

    if (slash > 0) {
        const group = groups.find(item => item.prefix === current.slice(0, slash));
        const model = current.slice(slash + 1);
        if (group && model && !group.models.includes(model)) group.models.unshift(model);
    } else if (current) {
        const first = groups[0];
        if (first && !first.models.includes(current)) first.models.unshift(current);
    }

    return groups;
}


/* --------------------------- the section --------------------------- */

const testStatus = new Map();
let sectionError = null;


function setSectionError(message) {

    sectionError = message;
    touch("settings");
}


async function runTest(id) {

    testStatus.set(id, "testing…");
    touch("settings");

    try {
        const response = await apiFetch(`/api/models?provider=${encodeURIComponent(id)}`);
        const payload = await response.json().catch(() => ({}));
        testStatus.set(
            id,
            response.ok
                ? `${Array.isArray(payload.models) ? payload.models.length : 0} models`
                : (payload.error || `HTTP ${response.status}`)
        );
    } catch (error) {
        testStatus.set(id, error.message || "the endpoint did not answer");
    }

    touch("settings");
}


/* Add / Edit: the key is typed once, stored as a secret, never shown again */
function openProviderDialog({ entry, entries, setting, onSave }) {

    const container = document.createElement("div");
    container.className = "provider-dialog-body";

    const types = state.settings.find(item => item.key === "AGENT_PROVIDER")?.values
        || ["openai-compatible"];

    const form = {
        id: entry?.id || "",
        type: entry?.type || types[0] || "openai-compatible",
        baseUrl: entry?.baseUrl || "",
        rawKey: "",
        clearKey: false,
        error: null
    };

    let open = true;

    const handle = Modal.open({
        title: entry ? `Edit ${entry.id}` : "Add provider",
        subtitle: entry ? "the id and its references stay as they are" : "a named endpoint layers can point at",
        size: "small",
        className: "provider-modal",
        body: container,
        footer: Modal.row(
            Modal.button("Cancel", "ghost", () => handle.close("cancel")),
            Modal.button("Save", "", () => commit())
        ),
        onClose: () => {
            open = false;
            render(null, container);
        }
    });

    const draw = () => {
        if (open) render(h(FormBody, {}), container);
    };

    function FormBody() {

        const configured = Boolean(entry && entry.apiKey);

        return html`<div class="provider-form">
            <label class="provider-field">
                <span>id</span>
                <input
                    value=${form.id}
                    disabled=${Boolean(entry)}
                    placeholder="p-anthropic"
                    autocomplete="off"
                    onInput=${event => { form.id = event.currentTarget.value; }}
                />
            </label>
            <label class="provider-field">
                <span>type</span>
                <select value=${form.type} onChange=${event => { form.type = event.currentTarget.value; }}>
                    ${types.map(name => html`<option key=${name} value=${name}>${name}</option>`)}
                </select>
            </label>
            <label class="provider-field">
                <span>base URL</span>
                <input
                    value=${form.baseUrl}
                    placeholder="https://api.anthropic.com"
                    autocomplete="off"
                    onInput=${event => { form.baseUrl = event.currentTarget.value; }}
                />
            </label>
            <label class="provider-field">
                <span>API key</span>
                <input
                    type="password"
                    value=${form.rawKey}
                    autocomplete="new-password"
                    placeholder=${configured ? "Key set — enter a replacement" : "Stored as a secret, never shown"}
                    onInput=${event => { form.rawKey = event.currentTarget.value; form.clearKey = false; }}
                />
            </label>
            ${configured ? html`<div class="provider-key-status hint">
                key set (${secretNameOf(entry)})
                <button
                    type="button"
                    class="ghost"
                    onClick=${() => { form.clearKey = true; form.rawKey = ""; draw(); }}
                >Clear key</button>
                ${form.clearKey ? html`<span class="provider-key-cleared">will be cleared on save</span>` : null}
            </div>` : null}
            ${form.error ? html`<p class="provider-form-error" role="alert">${form.error}</p>` : null}
        </div>`;
    }

    async function commit() {

        form.error = null;

        const id = String(form.id || "").trim();
        const baseUrl = String(form.baseUrl || "").trim();

        if (!ID_PATTERN.test(id)) {
            form.error = "id: lowercase letters, digits, - and _ only, no /";
            draw();
            return;
        }

        if (!entry && entries.some(item => item.id === id)) {
            form.error = `a provider with the id "${id}" already exists`;
            draw();
            return;
        }

        if (!baseUrl) {
            form.error = "base URL is required";
            draw();
            return;
        }

        let apiKey = form.clearKey ? "" : (entry?.apiKey || "");

        if (String(form.rawKey || "").trim()) {

            const name = `PROVIDER_${id.replace(/[^A-Za-z0-9_]/g, "_")}`;

            try {
                const response = await apiFetch(`/api/secrets/${name}`, {
                    method: "PUT",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ value: form.rawKey })
                });

                if (!response.ok) {
                    const payload = await response.json().catch(() => ({}));
                    form.error = payload.error || `the key was not stored (${response.status})`;
                    draw();
                    return;
                }
            } catch (error) {
                form.error = `the key was not stored: ${error.message || "network error"}`;
                draw();
                return;
            }

            apiKey = "${secret:" + name + "}";
        }

        const saved = { ...(entry || {}), id, type: form.type, baseUrl, apiKey };
        const next = entry
            ? entries.map(item => (item === entry ? saved : item))
            : [...entries, saved];

        handle.close("saved");
        sectionError = null;
        onSave(setting, { value: JSON.stringify(next) });
    }

    draw();

    return handle;
}


async function deleteProvider(entry, index, entries, setting, onSave) {

    const used = providersInUse(entries, state.settings);

    if (used.has(entry.id)) {
        setSectionError(`${entry.id} is used by ${used.get(entry.id).join(", ")}; point those layers elsewhere first.`);
        return;
    }

    const sure = await confirmDialog(`Delete provider ${entry.id}?`, {
        title: "Delete provider",
        confirmLabel: "Delete",
        confirmClass: "danger"
    });

    if (!sure) return;

    sectionError = null;
    onSave(setting, { value: JSON.stringify(entries.filter((_, position) => position !== index)) });
}


export function ProvidersSection({ setting, term = "", onSave }) {

    if (!setting) return null;

    const { entries, error } = parseProviders(setting);
    const search = String(term || "").toLowerCase();
    const own = ["providers", "named provider", setting.key].some(text => text.includes(search));
    const hit = entries.some(entry =>
        [entry.id, entry.type, entry.baseUrl].some(text => String(text || "").toLowerCase().includes(search))
    );
    const visible = search === "" || own || hit;

    return html`<div class="group providers-section" hidden=${!visible} data-key="PROVIDERS">
        <h3>providers</h3>
        <div class="group-card">
            ${error ? html`<p class="provider-section-error" role="alert">${error}</p>` : null}
            ${sectionError ? html`<p class="provider-section-error" role="alert">${sectionError}</p>` : null}
            ${entries.length === 0 && !error
                ? html`<p class="muted provider-empty">No named providers yet. Add one, then point a layer at it with an <code>id/model</code> reference.</p>`
                : null}
            ${entries.map((entry, index) => html`<div class="setting provider-entry" key=${entry.id} data-provider=${entry.id}>
                <div>
                    <div class="setting-title">
                        <span class="label" title=${entry.id}>${entry.id}</span>
                        <span class="src" title=${entry.type}>${entry.type}</span>
                    </div>
                    <code class="setting-key">${entry.baseUrl}</code>
                    <div class="hint provider-key-bar">
                        <span class="provider-key-value">key: ${secretNameOf(entry) ? `set (${secretNameOf(entry)})` : "not set"}</span>
                        ${secretNameOf(entry) ? html`<button
                            type="button"
                            class="ghost provider-key-copy"
                            title="copy the secret's name, never the key itself"
                            onClick=${() => {
                                navigator.clipboard?.writeText(secretNameOf(entry)).then(
                                    () => showToast({ message: "Secret name copied" }),
                                    () => showToast({ message: "Copy failed" })
                                );
                            }}
                        >Copy</button>` : null}
                        ${testStatus.has(entry.id) ? html`<span class="provider-test-status">${` · ${testStatus.get(entry.id)}`}</span>` : null}
                    </div>
                </div>
                <div class="provider-actions">
                    <button type="button" class="ghost" title="Ask this provider for its model list" onClick=${() => runTest(entry.id)}>Test</button>
                    <button type="button" class="ghost" onClick=${() => openProviderDialog({ entry, entries, setting, onSave })}>Edit</button>
                    <button type="button" class="ghost danger" onClick=${() => deleteProvider(entry, index, entries, setting, onSave)}>Delete</button>
                </div>
            </div>`)}
            <div class="setting provider-add">
                <div>
                    <div class="setting-title"><span class="label">Add provider</span></div>
                    <div class="hint">A named endpoint; its key is stored as a secret and only its name is ever shown.</div>
                </div>
                <div class="provider-actions">
                    <button type="button" class="ghost" onClick=${() => openProviderDialog({ entry: null, entries, setting, onSave })}>Add</button>
                </div>
            </div>
        </div>
    </div>`;
}
