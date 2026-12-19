/*
|--------------------------------------------------------------------------
| Settings view
|--------------------------------------------------------------------------
|
| The Settings and LLM settings modals draw the same body from the store
| (the section layout lives in settings-body.js). A save or a
| server-side change reloads the list and redraws in place, so
| the filter, the focused field, a value being typed, and a row's saved or
| rejected mark all survive (the old body was rebuilt from scratch on every
| reload and lost them).
|
| Text inputs are uncontrolled (defaultValue): a redraw never overwrites
| what the operator is typing, and a Persian IME composition is never cut.
| The row structure (.setting > div, control, span.src) is what app.css
| and the tests address.
|
| A row reads as a sentence: a readable title (MAX_ITERATIONS → "Max
| iterations"), the key itself small under it, then the control. A
| boolean is a switch, a short enum a row of tabs, a longer one (up to
| ten values) radio cards; a model opens the searchable model picker
| (model-picker.js); other long lists stay a <select>. Each
| group is one card under an uppercase section label.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { pickControl, RadioCards, Segmented, Toggle } from "./form-controls.js";
import { openModelPicker } from "./model-picker.js";
import { isLayerModelSetting, layerPickerGroups, unknownProviderRef } from "./providers-view.js";
import { modelErrorText } from "../ui/model-errors.js";


/*
| The newest catalog any settings view drew with: an open model picker
| reads it on each draw, so a list that finishes loading after the picker
| opened still fills it.
*/
const latestCatalog = { catalog: null, loading: false };


const LLM_KEYS = [
    "AGENT_PROVIDER", "AGENT_PROVIDER_REGION", "AGENT_BASE_URL", "AGENT_API_KEY",
    "AGENT_PROXY_URL", "AZURE_OPENAI_API_VERSION", "BEDROCK_ACCESS_KEY_ID",
    "BEDROCK_SECRET_ACCESS_KEY", "BEDROCK_SESSION_TOKEN"
];

const CATALOG_KEYS = [
    "AGENT_PROVIDER", "AGENT_PROVIDER_REGION", "AGENT_BASE_URL", "AGENT_API_KEY",
    "AZURE_OPENAI_API_VERSION", "BEDROCK_ACCESS_KEY_ID", "BEDROCK_SECRET_ACCESS_KEY",
    "BEDROCK_SESSION_TOKEN"
];


export function isLlmSetting(setting) {

    return String(setting.group || "").startsWith("endpoint") || LLM_KEYS.includes(setting.key);
}


/* a change to one of these can change which models the provider offers —
   the model keys too: a Provider/Model reference moves the list to
   that provider */
export function modelCatalogConfigChanged(key) {

    return CATALOG_KEYS.includes(key) ||
        /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_(BASE_URL|API_KEY|MODEL|MODEL_CHAIN)$/.test(key);
}


export function isModelSetting(setting) {

    return /(?:^|_)MODEL$/.test(setting.key);
}


function modelRole(key) {

    return key.match(/^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL$/)?.[1] || "MAIN";
}


/* words that stay in capitals in a readable title */
const ACRONYMS = new Set([
    "AI", "API", "CLI", "CPU", "HTTP", "HTTPS", "ID", "IDS", "JSON", "LLM", "MCP", "MS", "PR", "SSE", "TLS",
    "TTL", "UI", "URL", "URLS", "USD", "L1", "L2", "L3", "AWS", "TCP", "IO", "OS", "PTY"
]);

const UNITS = { MS: "(ms)", USD: "($)", BYTES: "(bytes)", CHARS: "(chars)", KB: "(KB)", MB: "(MB)", SECONDS: "(s)" };


/*
| MAX_ITERATIONS → "Max iterations", GIT_TIMEOUT_MS → "Git timeout (ms)",
| AGENT_CONSOLE_TOKENS → "Agent console tokens". The key itself shows on
| hover (the label's title) and stays in the row, hidden, for the filter.
*/
export function settingTitle(key) {

    const words = String(key || "").split("_").filter(Boolean);

    const unit = words.length > 1 && UNITS[words.at(-1)] ? UNITS[words.pop()] : "";

    const text = words.map((word, index) => {
        if (ACRONYMS.has(word)) return word;
        const lower = word.toLowerCase();
        return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    }).join(" ");

    return unit ? `${text} ${unit}` : text;
}


export function settingMatches(setting, term) {

    return term === "" ||
        setting.key.toLowerCase().includes(term) ||
        settingTitle(setting.key).toLowerCase().includes(term) ||
        String(setting.description || "").toLowerCase().includes(term);
}


function modelOptions(setting, catalog) {

    const current = setting.value || "";
    if (!catalog?.catalog) return [current];

    const offered =
        catalog.catalog.byRole?.[modelRole(setting.key)] || catalog.catalog.models || [];

    return [current, ...offered.filter(name => name !== current)];
}


function hintText(setting, status, catalog, catalogLoading = false) {

    if (status?.kind === "rejected" && status.message) {
        return status.message;
    }

    if (isModelSetting(setting)) {
        const unknown = unknownProviderRef(setting);
        if (unknown) {
            return `No provider named “${unknown}” exists in PROVIDERS, so this model cannot route. Pick one from a provider group, or clear the value.`;
        }
        /* the failure itself is said once, in the banner above (ModelListBanner) */
        if (catalog?.error) return "The model list is unavailable — see the message above.";
        if (isLayerModelSetting(setting)) {
            const roleError = catalog?.catalog?.errors?.[modelRole(setting.key)];
            if (roleError) return modelErrorText(roleError, catalog?.catalog?.error_kinds?.[modelRole(setting.key)], "This layer's model list could not be loaded");
        }
        if (catalogLoading && !catalog) return "Loading available models…";
    }

    return `${setting.description || ""}${setting.fixed ? " (fixed at startup)" : ""}`;
}


/*
| A secret field starts empty (the value never comes back), so emptying it
| changes nothing: a configured secret gets its own Clear button instead.
*/
function SecretControl({ setting, label, onSave, onClear }) {

    const configured = Boolean(setting.value) && !setting.fixed;

    return html`<div class="secret-control">
        <input
            type="password"
            aria-label=${label || settingTitle(setting.key)}
            autocomplete="new-password"
            placeholder=${setting.value ? "Configured — enter a replacement" : undefined}
            defaultValue=""
            disabled=${Boolean(setting.fixed)}
            onChange=${event => onSave(setting, event.currentTarget)}
        />
        ${configured ? html`<button
            type="button"
            class="ghost secret-clear"
            title=${`Clear ${setting.key}: save it as empty`}
            aria-label=${`Clear ${setting.key}`}
            onClick=${() => onClear(setting)}
        >Clear</button>` : null}
    </div>`;
}


/* the models a picker offers for one setting: the catalog's, the current one included */
function pickerList(setting) {

    const { catalog, loading } = latestCatalog;

    return {
        models: modelOptions(setting, catalog).filter(Boolean),
        loading: loading && !catalog,
        error: catalog?.error || catalog?.catalog?.errors?.[modelRole(setting.key)] || null,
        errorKind: catalog?.error ? catalog.kind : catalog?.catalog?.error_kinds?.[modelRole(setting.key)] || null,
        fetchedAt: catalog?.catalog?.fetched_at?.[modelRole(setting.key)] || null
    };
}


/* the button that shows a model setting and opens its picker */
/*
| `onModels` asks the controller for the catalog (cached there): a saved
| key or base URL drops the old list, and the picker must not open on a
| list that nobody reloads. `onClear` empties the setting from the
| picker's footer.
*/
export function ModelControl({ setting, label, choose, onClear, onModels, placeholder = null }) {

    const value = String(setting.value ?? "");
    /* an empty layer shows what it runs on instead (e.g. inherited from Main) */
    const shown = value || placeholder || "Choose a model";

    return html`<button
        type="button"
        class="model-picker-trigger"
        aria-haspopup="dialog"
        aria-label=${label}
        title=${value || "Choose a model"}
        disabled=${Boolean(setting.fixed)}
        onClick=${() => (onModels?.(), openModelPicker({
            title: label || setting.key,
            current: value,
            list: () => pickerList(setting),
            /* a layer model opens grouped by provider (id/model);
               latestCatalog.catalog is the /api/models result ({catalog}),
               layerPickerGroups wants the catalog itself */
            groups: () => layerPickerGroups(setting, latestCatalog.catalog?.catalog || null),
            regions: ["settings"],
            onChoose: name => { if (name !== value) choose(name); },
            /* empty = inherit: a cleared L1–L3 / Summary runs on Main's model */
            onClear: value && onClear ? () => onClear(setting) : null,
            clearLabel: isLayerModelSetting(setting) && modelRole(setting.key) !== "MAIN"
                ? "Clear — inherit Main's model"
                : "Clear model",
            /* fetch the lists again now: the server cache and the
               per-provider lists are skipped */
            onRefresh: onModels ? () => onModels({ refresh: true }) : null
        }))}
    >
        <span class=${`model-picker-value${value ? "" : " is-empty"}`}>${shown}</span>
    </button>`;
}


/* which control a setting gets: "toggle", "segmented", "cards", "model", "select" or "input" */
export function controlKind(setting) {

    if (setting.secret && setting.type !== "boolean" && setting.type !== "enum") return "secret";
    if (isModelSetting(setting)) return "model";
    if (setting.type === "boolean") return "toggle";
    if (setting.type === "enum") return pickControl(setting.values || []);

    return "input";
}


function Control({ setting, catalog, catalogLoading = false, label, onSave, onClear, onModels }) {

    const kind = controlKind(setting);

    if (kind === "secret") {
        return html`<${SecretControl} setting=${setting} label=${label} onSave=${onSave} onClear=${onClear} />`;
    }

    const save = event => onSave(setting, event.currentTarget);
    const choose = value => onSave(setting, { value: String(value) });

    if (kind === "toggle") {
        return html`<${Toggle}
            checked=${setting.value === true || setting.value === "true"}
            disabled=${setting.fixed}
            label=${label}
            onChange=${next => choose(next ? "true" : "false")}
        />`;
    }

    if (kind === "segmented" || kind === "cards") {
        const View = kind === "segmented" ? Segmented : RadioCards;
        return html`<${View}
            value=${String(setting.value ?? "")}
            options=${setting.values || []}
            disabled=${setting.fixed}
            label=${label}
            onChange=${choose}
        />`;
    }

    if (kind === "model") {
        latestCatalog.catalog = catalog || null;
        latestCatalog.loading = Boolean(catalogLoading);
        return html`<${ModelControl} setting=${setting} label=${label} choose=${choose} onClear=${onClear} onModels=${onModels} />`;
    }

    if (kind === "select") {

        const values = setting.values || [];

        return html`<select
            value=${String(setting.value ?? "")}
            disabled=${Boolean(setting.fixed)}
            aria-label=${label}
            title=${isModelSetting(setting) && catalog?.error ? catalog.error : undefined}
            onChange=${save}
        >
            ${values.map(option => html`<option key=${option} value=${option}>${option || "Choose a model"}</option>`)}
        </select>`;
    }

    return html`<input
        type=${setting.type === "number" ? "number" : "text"}
        min=${setting.min}
        max=${setting.max}
        aria-label=${label}
        defaultValue=${setting.value === null || setting.value === undefined ? "" : String(setting.value)}
        disabled=${Boolean(setting.fixed)}
        onChange=${save}
    />`;
}


/* `label` replaces the key as the title where a friendlier name reads better (the Options sheet) */
export function Row({ setting, status, catalog, catalogLoading, term = "", label = null, onSave, onReset, onClear, onModels }) {

    const catalogTrouble =
        isModelSetting(setting) &&
        (unknownProviderRef(setting) ||
            catalog?.error ||
            (isLayerModelSetting(setting) && catalog?.catalog?.errors?.[modelRole(setting.key)]));

    const classes = [
        "setting",
        `kind-${controlKind(setting)}`,
        status?.kind || "",
        catalogTrouble ? "model-list-unavailable" : ""
    ].filter(Boolean).join(" ");

    const resettable = setting.source === "override" && !setting.fixed;
    const title = label || settingTitle(setting.key);
    const unknownPrefix = isModelSetting(setting) ? unknownProviderRef(setting) : null;

    return html`<div
        class=${classes}
        data-key=${setting.key}
        data-hint=${String(setting.description || "").toLowerCase()}
        hidden=${!settingMatches(setting, term)}
    >
        <div>
            <div class="setting-title">
                <span class="label" title=${setting.key}>${title}</span>
                <span
                    class=${`src ${setting.source}${resettable ? " resettable" : ""}`}
                    title=${setting.source === "override"
                        ? "changed here; click to drop the change — a value from the environment (.env) or the default comes back. To empty it, use Clear."
                        : setting.source}
                    onClick=${resettable ? () => onReset(setting) : undefined}
                >${setting.source}</span>
                ${unknownPrefix ? html`<span
                    class="badge warn unknown-provider-badge"
                    title=${`No provider named “${unknownPrefix}” in PROVIDERS: this model cannot route`}
                >${`unknown provider: ${unknownPrefix}`}</span>` : null}
            </div>
            <code class="setting-key">${setting.key}</code>
            <div class="hint">${hintText(setting, status, catalog, catalogLoading)}</div>
        </div>
        <${Control} setting=${setting} catalog=${catalog} catalogLoading=${catalogLoading} label=${title} onSave=${onSave} onClear=${onClear} onModels=${onModels} />
    </div>`;
}


export const APPROVAL_MODES = ["auto", "prompt", "deny"];
