/*
|--------------------------------------------------------------------------
| Settings hub (G6-1 / UI-6.1)
|--------------------------------------------------------------------------
|
| What the general Settings modal draws on top of its setting rows, loaded
| on the first open (lazy, so the console's first paint is unchanged):
|
|   HubBar          one tab per group (Runtime, Context, Agents, Tools,
|                   Project, Models, Appearance, Data) that narrows the
|                   modal to that group, plus an All tab and an overflow menu,
|                   and the Basic / Advanced switch
|   DefaultModelRow the model every role runs on unless an agent or a
|                   layer sets its own: Main's layer model. It only ever
|                   saves a provider-qualified `id/model` whose id is a
|                   PROVIDERS entry — no bare name, no "default/" group
|                   and no AGENT_MODEL fallback
|   ThemeRow        System / Light / Dark (window.StructuredAiTheme)
|   LocalDataRow    "Delete local data": asks first, then removes every
|                   structured-ai key this browser keeps (theme,
|                   appearance, drafts, templates, the last chat and its
|                   model, notification switches…) and reloads. Nothing
|                   on the server is touched.
|
| The Basic level shows the everyday runtime settings only; Advanced (the
| default) shows everything. The choice is kept in this browser.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { Segmented } from "./form-controls.js";
import { ModelControl } from "./settings-view.js";
import { parseProviders } from "./providers-models.js";


export const LEVEL_KEY = "structured-ai.settings.level";

/* the app's own keys in localStorage / sessionStorage start with one of these */
export const LOCAL_PREFIXES = Object.freeze(["structured-ai.", "structured-ai-"]);

/* The setting groups (settings-definitions "group") each tab covers. */
export const HUB_GROUPS = Object.freeze([
    { id: "runtime", label: "Runtime", groups: ["budget", "policy", "persistence"], words: "runtime budget policy approval sandbox" },
    { id: "context", label: "Context", groups: ["memory", "archive", "journal", "context"], words: "context memory archive journal" },
    { id: "agents", label: "Agents", groups: ["delegation", "planning"], words: "agents delegation planning" },
    { id: "tools", label: "Tools & MCP", groups: ["tools", "mcp", "hooks"], words: "tools mcp hooks" },
    { id: "project", label: "Project", groups: ["output", "workspace", "folders"], words: "project output workspace folders" },
    { id: "models", label: "Models", groups: [], words: "models default model provider" },
    { id: "appearance", label: "Appearance", groups: [], words: "appearance theme light dark system text size motion haptics" },
    { id: "data", label: "Data", groups: [], words: "data delete local clear browser storage reset" }
]);

/* the everyday runtime settings (G6-1 "near the top"); Basic shows only these */
export const BASIC_KEYS = Object.freeze([
    "MAX_RUN_MS", "MODEL_IDLE_TIMEOUT_MS", "MAX_RESPONSE_TOKENS",
    "PROCESS_SANDBOX_MODE", "AGENT_APPROVAL", "AGENT_PROFILE", "PROVIDER_RPM"
]);


function storageOf(kind) {

    try {
        return typeof globalThis !== "undefined" && globalThis[kind] ? globalThis[kind] : null;
    } catch {
        return null;
    }
}


export function readLevel() {

    try {
        return storageOf("localStorage")?.getItem(LEVEL_KEY) === "basic" ? "basic" : "advanced";
    } catch {
        return "advanced";
    }
}


export function writeLevel(level) {

    try {
        storageOf("localStorage")?.setItem(LEVEL_KEY, level === "basic" ? "basic" : "advanced");
    } catch {
        /* private mode: this page only */
    }
}


/* Which tab a settings group belongs to ("" for none). */
export function hubOf(group) {

    return HUB_GROUPS.find(entry => entry.groups.includes(group))?.id || "";
}


export function isBasic(setting) {

    return BASIC_KEYS.includes(setting.key);
}


/* Is a hub section (models / appearance / data) shown for this tab and term? */
export function sectionShown(id, ui) {

    if (ui.hub && ui.hub !== id) return false;
    const entry = HUB_GROUPS.find(item => item.id === id);
    return ui.filter === "" || Boolean(entry && entry.words.split(" ").some(word => word.includes(ui.filter)));
}


/*
| A model reference the default model may store: `id/model`, where id is
| a PROVIDERS entry. Returns null when it may, else the reason it may not.
*/
export function qualifiedRefProblem(value, providers) {

    const ref = String(value || "").trim();
    const slash = ref.indexOf("/");

    if (!ref) return "Pick a model.";
    if (slash <= 0 || slash === ref.length - 1) return `“${ref}” names no provider: pick the model from a provider group (provider/model).`;

    const id = ref.slice(0, slash);
    const { entries } = parseProviders(providers);

    if (id === "default") return "There is no “default” provider: pick the model from a provider group.";
    if (!entries.some(entry => entry.id === id)) return `No provider named “${id}” exists in PROVIDERS.`;
    if (entries.some(entry => entry.id === id && entry.enabled === false)) return `Provider “${id}” is disabled: enable it in Providers or pick a model from an enabled provider.`;

    return null;
}


const TABS = [{ id: "", label: "All" }, ...HUB_GROUPS];


function pickTab(row, id, onHub) {

    const tab = [...row.querySelectorAll('[role="tab"]')].find(item => item.dataset.hub === id);
    if (!tab) return;

    const menu = row.querySelector("details");
    if (menu) menu.open = false;
    onHub(id);
    tab.focus({ preventScroll: true });
    const strip = tab.parentElement;
    const bounds = strip.getBoundingClientRect();
    const button = tab.getBoundingClientRect();
    if (button.left < bounds.left) strip.scrollLeft += button.left - bounds.left;
    else if (button.right > bounds.right) strip.scrollLeft += button.right - bounds.right;
}


export function HubBar({ ui, onHub, onLevel }) {

    return html`<div class="settings-hub-bar">
        <div class="mcp-tabs-row settings-hub-tabs">
            <div class="mcp-tabs" role="tablist" aria-label="Settings sections"
                onKeyDown=${event => {
                    const index = TABS.findIndex(tab => tab.id === ui.hub);
                    const last = TABS.length - 1;
                    const next = { ArrowLeft: index > 0 ? index - 1 : last,
                        ArrowRight: index < last ? index + 1 : 0, Home: 0, End: last }[event.key];
                    if (!Number.isInteger(next)) return;
                    event.preventDefault();
                    pickTab(event.currentTarget.parentElement, TABS[next].id, onHub);
                }}>
                ${TABS.map(({ id, label }) => html`<button
                    key=${label}
                    id=${`settings-tab-${id || "all"}`}
                    type="button"
                    role="tab"
                    class=${`mcp-tab${ui.hub === id ? " active" : ""}`}
                    data-hub=${id}
                    aria-selected=${ui.hub === id ? "true" : "false"}
                    aria-controls="settings-tab-panel"
                    tabIndex=${ui.hub === id ? 0 : -1}
                    onClick=${event => pickTab(event.currentTarget.closest(".settings-hub-tabs"), id, onHub)}
                >${label}</button>`)}
            </div>
            <details class="mcp-tab-menu" onKeyDown=${event => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary").focus();
            }}>
                <summary class="ghost mcp-tab-menu-button" title="All settings tabs" aria-label="All settings tabs">⋯</summary>
                <div class="mcp-tab-menu-list" role="group" aria-label="Settings sections">
                    ${TABS.map(({ id, label }) => html`<button
                        key=${label}
                        type="button"
                        class=${`mcp-tab-menu-item${ui.hub === id ? " active" : ""}`}
                        data-hub=${id}
                        aria-current=${ui.hub === id ? "true" : undefined}
                        onClick=${event => pickTab(event.currentTarget.closest(".settings-hub-tabs"), id, onHub)}
                    >${label}</button>`)}
                </div>
            </details>
        </div>
        <${Segmented}
            className="settings-level"
            label="Settings level"
            value=${ui.level}
            options=${[{ value: "basic", label: "Basic" }, { value: "advanced", label: "Advanced" }]}
            onChange=${onLevel}
        />
    </div>`;
}

/*
| The default model: Main's layer model (ENDPOINT_MAIN_MODEL), which every
| role inherits unless an agent or its layer sets its own. The picker
| offers provider groups only; a value without a known provider prefix
| is refused here and shown as a warning when it is already stored.
*/
export function DefaultModelRow({ setting, providers, status, ui, onChoose, onModels, chainActive = false }) {

    if (!setting || !sectionShown("models", ui)) return null;

    const stored = String(setting.value || "");
    const storedProblem = stored ? qualifiedRefProblem(stored, providers) : null;
    const rejected = status?.kind === "rejected" ? status.message : null;

    return html`<div class="group settings-default-model" key="default-model" data-hub="models">
        <h3>Models</h3>
        <div class="group-card">
            <div class=${`setting kind-model default-model-row${rejected || storedProblem ? " rejected" : ""}`} data-key="DEFAULT_MODEL">
                <div>
                    <div class="setting-title"><span class="label" title="ENDPOINT_MAIN_MODEL">Default model</span></div>
                    <div class="hint">${rejected || storedProblem || (chainActive ? "Main currently uses its chain in LLM Settings → Model routing. This single model is kept for when that chain is empty." : "Used unless an agent or its layer sets its own model or routing chain. Saved as provider/model.")}</div>
                </div>
                <${ModelControl}
                    setting=${setting}
                    label="Default model"
                    choose=${onChoose}
                    onClear=${null}
                    onModels=${onModels}
                />
            </div>
        </div>
    </div>`;
}


export function ThemeRow({ onTheme }) {

    const theme = typeof window !== "undefined" ? window.StructuredAiTheme : null;
    if (!theme) return null;

    return html`<div class="setting appearance-row theme-row" data-key="THEME">
        <div class="setting-title"><span class="label">THEME</span></div>
        <div class="hint">System follows the device's light or dark setting.</div>
        <${Segmented}
            label="Theme"
            value=${theme.get()}
            options=${[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
            onChange=${onTheme}
        />
    </div>`;
}


export function LocalDataRow({ ui, onDelete }) {

    if (!sectionShown("data", ui)) return null;

    return html`<div class="group settings-local-data" key="local-data" data-hub="data">
        <h3>Data</h3>
        <div class="group-card">
            <div class="setting local-data-row" data-key="DELETE_LOCAL_DATA">
                <div>
                    <div class="setting-title"><span class="label">Delete local data</span></div>
                    <div class="hint">Removes what this browser keeps for the app: theme and appearance, drafts, task templates, the last chat and its model, notification switches. Conversations and settings on the server stay.</div>
                </div>
                <button type="button" class="danger local-data-delete" onClick=${onDelete}>Delete…</button>
            </div>
        </div>
    </div>`;
}


/* every app key in one Storage, removed; returns how many went */
function clearStorage(store) {

    if (!store) return 0;

    const all = typeof store.key === "function"
        ? Array.from({ length: store.length || 0 }, (_, index) => store.key(index))
        : Object.keys(store);
    const keys = all.filter(key => key && LOCAL_PREFIXES.some(prefix => key.startsWith(prefix)));
    for (const key of keys) store.removeItem(key);

    return keys.length;
}


/*
| Asks, then clears this app's keys from localStorage and sessionStorage
| (other sites' and other apps' keys on the same origin stay) and
| reloads, so nothing in memory writes them back. Resolves to the number
| of keys removed, or null when the operator said no.
*/
export async function deleteLocalData({ ask, reload = () => globalThis.location?.reload() }) {

    const sure = await ask("Delete what this browser keeps for the app? Theme, appearance, drafts, task templates and the remembered chat are reset. Conversations and settings on the server are not touched.", {
        title: "Delete local data",
        confirmLabel: "Delete",
        confirmClass: "danger"
    });

    if (!sure) return null;

    let removed = 0;
    try {
        removed += clearStorage(storageOf("localStorage"));
        removed += clearStorage(storageOf("sessionStorage"));
    } catch {
        /* storage is switched off: nothing was kept */
    }

    reload();
    return removed;
}


/* lazy(() => import("./settings-hub.js"), "hubModule") resolves to this module's parts */
export function hubModule() {

    return { HubBar, DefaultModelRow, ThemeRow, LocalDataRow, deleteLocalData, qualifiedRefProblem, hubOf, isBasic, readLevel, writeLevel, sectionShown };
}
