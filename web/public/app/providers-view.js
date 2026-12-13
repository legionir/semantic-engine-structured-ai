import { html, h, render } from "./dom.js";
import { state, touch } from "./store.js";
import { apiFetch } from "./auth-transport.js";
import { confirmDialog } from "./operator-api.js";
import { showToast } from "../ui/toast.js";
import { ID_PATTERN, recordProviderTest, isLayerModelSetting, parseProviders, providerEnabled, unknownProviderRef, secretNameOf, providersInUse, loadProviderModels, forgetProviderModels, layerPickerGroups } from "./providers-models.js";
import { openDialog } from "./dialog.js";
export { isLayerModelSetting, parseProviders, providerEnabled, unknownProviderRef, secretNameOf, providersInUse, loadProviderModels, forgetProviderModels, layerPickerGroups } from "./providers-models.js";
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

    /* G6-2: the round trip is kept and shown in the model picker */
    const started = Date.now();

    try {
        const response = await apiFetch(`/api/models?provider=${encodeURIComponent(id)}`);
        const payload = await response.json().catch(() => ({}));
        const ms = Date.now() - started;
        recordProviderTest(id, { ms, ok: response.ok });
        testStatus.set(
            id,
            response.ok
                ? `${Array.isArray(payload.models) ? payload.models.length : 0} models · ${ms} ms`
                : (payload.error || `HTTP ${response.status}`)
        );
    } catch (error) {
        recordProviderTest(id, { ms: Date.now() - started, ok: false });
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

    const handle = openDialog({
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


/*
| Enable / Disable: the server flips the entry's `enabled` flag (the rest
| of its config stays) and every client reads it from PROVIDERS; the
| saved setting it answers with replaces ours, so the pickers drop or
| bring back the provider's models at once.
*/
async function setProviderEnabled(entry, enabled) {

    try {
        const response = await apiFetch(`/api/settings/providers/${encodeURIComponent(entry.id)}/enabled`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled })
        });
        const payload = await response.json().catch(() => ({}));

        if (!response.ok) {
            setSectionError(payload.error || `${entry.id} was not ${enabled ? "enabled" : "disabled"} (${response.status})`);
            return;
        }

        if (payload.setting) {
            state.settings = state.settings.map(item => (item.key === payload.setting.key ? payload.setting : item));
        }

        delete state.providerModels[entry.id];
        sectionError = null;
        touch("settings");
    } catch (error) {
        setSectionError(`${entry.id} was not ${enabled ? "enabled" : "disabled"}: ${error.message || "network error"}`);
    }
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
            ${entries.map((entry, index) => html`<div class=${`setting provider-entry${providerEnabled(entry) ? "" : " is-disabled"}`} key=${entry.id} data-provider=${entry.id} data-enabled=${providerEnabled(entry) ? "true" : "false"}>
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
                    <button
                        type="button"
                        role="switch"
                        class="ghost provider-toggle"
                        aria-checked=${providerEnabled(entry) ? "true" : "false"}
                        aria-label=${`${entry.id} enabled`}
                        title=${providerEnabled(entry) ? "Disable: hide this provider's models from every model list (its config is kept)" : "Enable: list this provider's models again"}
                        onClick=${() => setProviderEnabled(entry, !providerEnabled(entry))}
                    >${providerEnabled(entry) ? "Enabled" : "Disabled"}</button>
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
