/*
|--------------------------------------------------------------------------
| Settings
|--------------------------------------------------------------------------
|
| The Settings and LLM settings modals, saving and resetting one setting,
| the model catalog, and the two runtime policy controls (approval mode and
| auto-continue) that the header and Settings both draw.
*/

import { state, touch } from "./store.js";
import { mountInModal } from "./dom.js";
import { APPROVAL_MODES, controlKind, isLlmSetting, isModelSetting, modelCatalogConfigChanged } from "./settings-view.js";
import { SettingsBody } from "./settings-body.js";
import { failureText } from "./console-core.js";
import { apiFetch } from "./auth-transport.js";
import { confirmDialog } from "./operator-api.js";
import { forgetProviderModels } from "./providers-view.js";
import { notify } from "../ui/notify.js";
import { loadLayerAgents } from "./layer-agents.js";
import { lazy } from "./lazy.js";


/* G6-1: the hub's tabs, levels, default model and local data (first open only) */
const loadHub = lazy(() => import("./settings-hub.js"), "hubModule");


/* one aggregate request per catalog; a failure is kept for 10 s so a
   redraw does not repeat the same upstream fan-out. `refresh` (the
   picker's Refresh) skips both this cache and the server's, and drops
   the per-provider lists so they are fetched again too. */
function loadModelCatalog({ refresh = false } = {}) {

    if (!refresh && state.modelCatalog && state.modelCatalog.expiresAt > Date.now()) {
        return state.modelCatalog.promise;
    }

    if (refresh) forgetProviderModels();

    /* a success is reused for 5 min, like the server's own cache */
    const entry = { expiresAt: Infinity, promise: null };
    state.modelCatalogLoading = true;
    touch("settings");

    entry.promise = apiFetch(`/api/models${refresh ? "?refresh=1" : ""}`)
        .then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (state.modelCatalog === entry && Array.isArray(payload.roles)) {
                state.modelRoles = payload.roles;
            }
            if (!response.ok) {
                throw Object.assign(new Error(payload.error || `Model endpoint returned HTTP ${response.status}.`), { kind: payload.kind || null });
            }
            if (!Array.isArray(payload.models) || !payload.byRole) {
                throw new Error(payload.error || "Model endpoint returned an invalid catalog.");
            }
            return payload;
        })
        .then(catalog => {
            entry.expiresAt = Date.now() + 5 * 60_000;
            if (state.modelCatalog === entry) {
                state.modelCatalogLoading = false;
                state.modelCatalogResult = { catalog };
                touch("settings");
            }
            return catalog;
        })
        .catch(error => {
            entry.expiresAt = Date.now() + 10_000;
            if (state.modelCatalog === entry) {
                state.modelCatalogLoading = false;
                state.modelCatalogResult = { error: error.message, kind: error.kind || null };
                touch("settings");
            }
            throw error;
        });

    entry.promise.catch(() => {});
    state.modelCatalog = entry;

    return entry.promise;
}


/* what each role runs on now (model, source, provider) — no upstream call */
async function loadEffectiveModels() {

    try {
        const response = await apiFetch("/api/models/effective");
        if (!response.ok) return;
        const payload = await response.json().catch(() => ({}));
        if (Array.isArray(payload.roles)) {
            state.modelRoles = payload.roles;
            touch("settings");
        }
    } catch {
        /* the list keeps what it has */
    }
}


function forgetModelCatalog() {

    state.modelCatalog = null;
    state.modelCatalogResult = null;
}


function markSetting(key, kind, message = null) {

    if (kind) {
        state.settingsStatus.set(key, { kind, message });
    } else {
        state.settingsStatus.delete(key);
    }

    touch("settings");
}


/* one POST of a value, shared by saves and session-undo: marks saved or
   rejected, refreshes the catalog when the models may have moved, and
   reloads the list. Returns true when the server kept the value. */
async function postSettingValue(setting, value) {

    let failure = null;

    try {
        const response = await apiFetch("/api/settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ key: setting.key, value })
        });
        if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            failure = payload.error || `request failed (${response.status})`;
        }
    } catch (error) {
        failure = `not saved: ${error.message || "network error"}`;
    }

    if (failure) {
        markSetting(setting.key, "rejected", failure);
        return false;
    }

    if (modelCatalogConfigChanged(setting.key)) {
        forgetModelCatalog();
        void loadEffectiveModels();
    }

    markSetting(setting.key, "saved");
    setTimeout(() => {
        if (state.settingsStatus.get(setting.key)?.kind === "saved") markSetting(setting.key, null);
    }, 800);

    await loadSettings();
    return true;
}


async function saveSetting(setting, control) {

    const kept = await postSettingValue(setting, control.value);

    /* the field shows the value that is actually in effect again */
    if (!kept) control.value = setting.secret ? "" : String(setting.value ?? "");
    else if (setting.secret) control.value = "";
}


/* a secret saved as empty: asked first, it may switch a provider off */
async function clearSecretSetting(setting) {

    const sure = await confirmDialog(`Clear ${setting.key}? It is saved as empty and the current value is gone.`, {
        title: "Clear secret",
        confirmLabel: "Clear",
        confirmClass: "danger"
    });

    if (sure) await saveSetting(setting, { value: "" });
}


/* a model saved as empty: the picker's Clear action; re-picking is cheap,
   so no confirmation stands in the way */
async function clearModelSetting(setting) {

    await saveSetting(setting, { value: "" });
}


async function clearSetting(setting) {

    if (controlKind(setting) === "model") {
        await clearModelSetting(setting);
        return;
    }

    await clearSecretSetting(setting);
}


async function resetSetting(setting) {

    try {
        const response = await apiFetch("/api/settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ key: setting.key, reset: true })
        });
        if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            markSetting(setting.key, "rejected", payload.error || `request failed (${response.status})`);
            return;
        }
    } catch (error) {
        markSetting(setting.key, "rejected", `not restored: ${error.message || "network error"}`);
        return;
    }

    if (modelCatalogConfigChanged(setting.key)) {
        forgetModelCatalog();
        void loadEffectiveModels();
    }

    markSetting(setting.key, null);
    loadSettings();
}


let settingsRequest = 0;

export async function loadSettings() {
    const request = ++settingsRequest;
    const revision = state.providerSettingsRevision;
    if (state.settings.length === 0) {
        state.settingsLoading = true;
        touch("settings");
    }

    try {
        const response = await apiFetch("/api/settings");
        if (!response.ok) return;
        const payload = await response.json();
        if (request !== settingsRequest || !Array.isArray(payload.settings)) return;
        const confirmedProvider = state.settings.find(item => item.key === "PROVIDERS");
        state.settings = revision !== state.providerSettingsRevision && confirmedProvider
            ? payload.settings.map(item => item.key === "PROVIDERS" ? confirmedProvider : item)
            : payload.settings;
    } catch {
        /* the modal keeps the list it has; Reload tries again */
        return;
    } finally {
        if (request === settingsRequest) state.settingsLoading = false;
    }

    touch("settings");
}


/* the body of one settings modal, drawn from the store; settings that
   only take effect after a restart (fixed at startup) are not editable
   here — they live in the environment file, and the modal's promise is
   "applied on next use, no restart" */
function mountSettings(handle, kind, filter = "") {

    /* openSettings({ filter }) opens already filtered (the sandbox banner's action) */
    const initial = String(filter || "").trim().toLowerCase();
    /* G6-1: per-modal session state — first-seen values for "changed
       only", and the undo stack of values this session replaced.
       Secrets are never recorded, so they can never be restored here. */
    const ui = { filter: initial, initial, changedOnly: false, seen: new Map(), undo: [], hub: "", level: "advanced", parts: null };
    const llm = kind === "llm";

    if (!llm) {
        void Promise.resolve(loadHub()).then(parts => {
            if (!parts) return;
            ui.parts = parts;
            ui.level = parts.readLevel();
            touch("settings");
        });
    }

    const findSetting = key => state.settings.find(setting => setting.key === key);

    async function tracked(fn, setting, arg) {
        const prev = setting.secret ? null : String(setting.value ?? "");
        const result = await fn(setting, arg);
        if (prev !== null && state.settingsStatus.get(setting.key)?.kind !== "rejected") {
            ui.undo.push({ key: setting.key, value: prev });
            if (ui.undo.length > 50) ui.undo.shift();
        }
        return result;
    }

    async function undoLast() {
        const entry = ui.undo.pop();
        if (!entry) return;
        const setting = findSetting(entry.key);
        if (!setting || setting.secret) {
            touch("settings");
            return;
        }
        await postSettingValue(setting, entry.value);
    }

    const dispose = mountInModal(
        handle,
        () => SettingsBody({
            list: state.settings.filter(setting => isLlmSetting(setting) === llm && !setting.fixed),
            ui,
            status: state.settingsStatus,
            catalog: state.modelCatalogResult,
            roles: state.modelRoles,
            agents: llm ? state.layerAgents : null,
            loading: state.settingsLoading,
            catalogLoading: state.modelCatalogLoading,
            policy: llm ? null : {
                approvalMode: state.approvalMode,
                autoContinue: state.autoContinue,
                onApprovalMode: changeApprovalMode,
                onAutoContinue: changeAutoContinue
            },
            onFilter: value => {
                ui.filter = value;
                /* Search across all sections, as from a prefiltered link. */
                if (value && ui.hub) ui.hub = "";
                touch("settings");
            },
            onSave: (setting, control) => tracked(saveSetting, setting, control),
            onSaveChain: (setting, value) => tracked(postSettingValue, setting, value),
            mainModelChain: findSetting("ENDPOINT_MAIN_MODEL_CHAIN"),
            onReset: setting => tracked(resetSetting, setting),
            onClear: setting => tracked(clearSetting, setting),
            onChangedOnly: next => { ui.changedOnly = next; touch("settings"); },
            onUndo: () => undoLast(),
            onAppearance: patch => {
                try {
                    if (typeof window !== "undefined" && window.StructuredAiAppearance) window.StructuredAiAppearance.set(patch);
                } catch {
                    /* private mode: the page-only value stands */
                }
                touch("settings");
            },
            onModels: options => loadModelCatalog(options).catch(() => {}),
            hub: ui.parts,
            defaultModel: llm ? null : findSetting("ENDPOINT_MAIN_MODEL") || null,
            providersSetting: findSetting("PROVIDERS") || null,
            onHub: id => {
                if (ui.hub === id) return;
                ui.hub = id;
                touch("settings");
            },
            onLevel: level => { ui.level = level === "basic" ? "basic" : "advanced"; ui.parts?.writeLevel(ui.level); touch("settings"); },
            onTheme: value => { window.StructuredAiTheme?.set(value); touch("settings"); },
            onDefaultModel: value => {
                const setting = findSetting("ENDPOINT_MAIN_MODEL");
                const problem = setting && ui.parts ? ui.parts.qualifiedRefProblem(value, findSetting("PROVIDERS")) : "Not ready yet.";
                if (problem) markSetting("ENDPOINT_MAIN_MODEL", "rejected", problem);
                else void tracked(saveSetting, setting, { value: String(value).trim() });
            },
            onDeleteLocal: () => ui.parts?.deleteLocalData({ ask: confirmDialog })
        }),
        ["settings", "header"],
        {},
        "settings"
    );

    if (state.settings.some(setting => isLlmSetting(setting) === llm && isModelSetting(setting))) {
        loadModelCatalog().catch(() => {});
    }

    return { dispose, ui };
}


export function openSettings({ filter = "" } = {}) {

    if (state.settingsModal && state.settingsModal.isOpen()) {
        return;
    }

    let view = null;

    const handle = Modal.open({
        title: "Settings",
        subtitle: "applied on next use, no restart",
        size: "large",
        className: "settings-modal",
        footer: Modal.row(
            Modal.button("Reload", "ghost", () => loadSettings()),
            Modal.button("Close", "", () => handle.close("footer"))
        ),
        onClose: () => {
            view?.dispose();
            state.settingsModal = null;
        }
    });

    state.settingsModal = handle;
    view = mountSettings(handle, "general", filter);

    loadSettings();
}


export function openLlmSettings() {

    if (state.llmSettingsModal && state.llmSettingsModal.isOpen()) return;

    let view = null;

    const handle = Modal.open({
        title: "LLM settings",
        subtitle: "Providers, model layers, and proxy",
        size: "large",
        className: "settings-modal",
        footer: Modal.row(
            Modal.button("Reload", "ghost", () => loadSettings()),
            Modal.button("Close", "", () => handle.close("footer"))
        ),
        onClose: () => {
            view?.dispose();
            state.llmSettingsModal = null;
        }
    });

    state.llmSettingsModal = handle;
    view = mountSettings(handle, "llm");

    loadSettings();
    void loadLayerAgents();
}


/* Writes to the runtime policy are ordered, including after a transient error. */
let runtimePolicyTail = Promise.resolve();
const pendingRuntimePolicy = new Map();

function saveRuntimePolicy({ field, url, body, value, label, snapshotField }) {
    const pending = pendingRuntimePolicy.get(field);
    if (value === (pending ? pending.value : state[field])) return;
    const intent = { value };
    pendingRuntimePolicy.set(field, intent);
    touch("header");
    runtimePolicyTail = runtimePolicyTail.then(async () => {
        let published = false;
        let errorText = "";
        try {
            const response = await apiFetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body)
            });
            if (response.ok) {
                state[field] = value;
                published = true;
            } else {
                errorText = await failureText(response, `${label} was not changed`);
            }
        } catch (error) {
            errorText = `${label} could not be confirmed: ${error.message || "network error"}`;
        }
        if (!published) {
            try {
                const response = await apiFetch("/api/state");
                const payload = response.ok ? await response.json() : null;
                if (payload && typeof payload[snapshotField] === typeof value) state[field] = payload[snapshotField];
                else errorText += " The current server value could not be verified.";
            } catch {
                errorText += " The current server value could not be verified.";
            }
            notify(errorText);
        }
        if (pendingRuntimePolicy.get(field) === intent) pendingRuntimePolicy.delete(field);
        touch("header", "settings");
    });
}

export function changeAutoContinue(value) {
    const next = Boolean(value);
    saveRuntimePolicy({ field: "autoContinue", snapshotField: "auto_continue", url: "/api/settings",
        body: { key: "AUTO_CONTINUE", value: next }, value: next, label: "Auto-continue" });
}

export function changeApprovalMode(value) {
    const next = String(value ?? "");
    if (!APPROVAL_MODES.includes(next)) return;
    saveRuntimePolicy({ field: "approvalMode", snapshotField: "approval_mode", url: "/api/approval-mode",
        body: { mode: next }, value: next, label: "Approval mode" });
}

/* the Options sheet draws a few of the same rows */
export { loadModelCatalog, loadEffectiveModels, clearSetting, resetSetting, saveSetting };
