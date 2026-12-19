/*
|--------------------------------------------------------------------------|
| Settings body
|--------------------------------------------------------------------------|
|
| The body both settings modals mount: the section skeleton of the LLM
| settings (Provider, Layers, Global config, then the five agent
| configs), the general Settings groups under their own headings, and
| the runtime policy row. The row itself (Row, Control, the model
| picker) lives in settings-view.js — this module only lays them out.
|
|   - a layer's own value overrides the global config for that layer;
|     an empty one inherits it
|   - provider identity and credentials (Agent provider / API key /
|     base URL, and the per-layer pair) are drawn nowhere here: the
|     endpoint comes from the PROVIDERS entry a model points at
|   - settings that only take effect after a restart are filtered out
|     by the controller before the body is drawn
|--------------------------------------------------------------------------|
*/

import { html } from "./dom.js";
import { SkeletonRows } from "./skeleton-view.js";
import { Toggle, Segmented } from "./form-controls.js";
import { Row, settingMatches } from "./settings-view.js";
import { ProvidersSection, isLayerModelSetting } from "./providers-view.js";
import { modelErrorText } from "../ui/model-errors.js";
import { ModelRoutingSettings, isModelChain, hasModelChain } from "./model-routing-settings.js";
import { LayerAgents } from "./layer-agents.js";


/* G6-1: runtime budget right after the endpoint sections so MAX_RUN_MS,
   timeouts and approval controls are within the first screen of settings. */
const GROUP_ORDER = [
    "endpoint",
    "endpoint.main", "endpoint.l1", "endpoint.l2", "endpoint.l3", "endpoint.summary",
    "budget",
    "memory", "archive", "journal", "context", "delegation", "planning", "hooks",
    "persistence", "policy", "tools", "mcp", "output", "workspace", "folders"
];

function groupSettings(list) {

    const groups = new Map();

    for (const setting of list) {
        if (!groups.has(setting.group)) groups.set(setting.group, []);
        groups.get(setting.group).push(setting);
    }

    return [...groups.entries()].sort(
        ([a], [b]) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b)
    );
}


/* the LLM modal's per-layer sections, in order */
const ROLE_GROUPS = ["endpoint.main", "endpoint.l1", "endpoint.l2", "endpoint.l3", "endpoint.summary"];

const ROLE_TITLES = Object.freeze({
    "endpoint.main": "main agent config",
    "endpoint.l1": "l1 agent config",
    "endpoint.l2": "l2 agent config",
    "endpoint.l3": "l3 agent config",
    "endpoint.summary": "summary agent config"
});

/*
| Provider identity and credentials belong to the Provider section only:
| the global config and the layer configs read the endpoint from the
| PROVIDERS entry a model points at, never from their own fields.
*/
const PROVIDER_SOURCED = new Set([
    "AGENT_PROVIDER", "AGENT_PROVIDER_REGION", "AGENT_BASE_URL", "AGENT_API_KEY",
    "AZURE_OPENAI_API_VERSION", "BEDROCK_ACCESS_KEY_ID",
    "BEDROCK_SECRET_ACCESS_KEY", "BEDROCK_SESSION_TOKEN"
]);

/* the same pair, per layer: ENDPOINT_<LAYER>_BASE_URL / _API_KEY */
const LAYER_ENDPOINT_RE = /^ENDPOINT_(?:MAIN|L1|L2|L3|SUMMARY)_(?:BASE_URL|API_KEY)$/;


/*
| Phase 3: the five layer models together, each opening the picker
| grouped by provider (default, then one group per PROVIDERS entry), so
| a choice saves as `id/model` and the next run uses that provider.
*/
function LayersSection({ layers, agents, status, catalog, catalogLoading, term, onSave, onReset, onClear, onModels }) {

    const show = layers.length > 0 && (
        term === "" ||
        "layers layer model provider".includes(term) ||
        layers.some(setting => settingMatches(setting, term))
    );

    return html`<div class="group layers-section" hidden=${!show}>
        <h3>layers</h3>
        <div class="group-card"><p class="section-note">Single-model settings apply when a layer has no routing chain.</p>${layers.map(setting => html`<${Row}
            key=${setting.key}
            setting=${setting}
            status=${status.get(setting.key)}
            catalog=${catalog}
            catalogLoading=${catalogLoading}
            term=${term}
            onSave=${onSave}
            onReset=${onReset}
            onClear=${onClear}
            onModels=${onModels}
        />
        <${LayerAgents} key=${`${setting.key}:agents`} role=${setting.key.replace(/^ENDPOINT_|_MODEL$/g, "")} view=${agents} />`)}</div>
    </div>`;
}


/*
| The model list failed to load: said once for the whole page, with what
| to do about it and a Retry, instead of under every model row.
*/
function ModelListBanner({ catalog, catalogLoading, onModels }) {

    if (!catalog?.error) return null;

    return html`<div class="model-list-banner" role="alert" data-kind=${catalog.kind || "unknown"}>
        <p>${modelErrorText(catalog.error, catalog.kind)}</p>
        ${onModels ? html`<button
            type="button"
            class="ghost model-list-retry"
            disabled=${Boolean(catalogLoading)}
            onClick=${() => onModels({ refresh: true })}
        >${catalogLoading ? "Retrying…" : "Retry"}</button>` : null}
    </div>`;
}


/*
| One config card of the LLM modal (Global config, then Main/L1/L2/L3/
| Summary): rows that inherit the global value until they set their own —
| a value saved here overrides the global config for that layer.
*/
function ConfigSection({ title, note, settings, status, catalog, catalogLoading, term, onSave, onReset, onClear, onModels }) {

    const show = settings.length > 0 && (
        term === "" ||
        title.includes(term) ||
        settings.some(setting => settingMatches(setting, term))
    );

    return html`<div class="group config-section" hidden=${!show}>
        <h3>${title}</h3>
        <div class="group-card">
            ${note ? html`<p class="section-note">${note}</p>` : null}
            ${settings.map(setting => html`<${Row}
                key=${setting.key}
                setting=${setting}
                status=${status.get(setting.key)}
                catalog=${catalog}
                catalogLoading=${catalogLoading}
                term=${term}
                onSave=${onSave}
                onReset=${onReset}
                onClear=${onClear}
                onModels=${onModels}
            />`)}
        </div>
    </div>`;
}


/* what the settings filter matches the runtime policy row against */
const UNTIL_DONE_POLICY_TEXT = `runtime policy until done until_done auto continue true false keep starting cycles`;


const ROLE_LABELS = Object.freeze({ MAIN: "Main", L1: "L1", L2: "L2", L3: "L3", SUMMARY: "Summary" });

const SOURCE_LABELS = Object.freeze({
    console: "this session",
    agent: "agent definition",
    layer: "layer",
    chain: "first in routing chain",
    "inherited:MAIN-chain": "first in Main's chain",
    "inherited:MAIN": "inherited from Main"
});

/*
| The "default model" is Main's layer model (the Settings hub edits it as
| provider/model only, settings-hub.js); there is no other fallback and no
| AGENT_MODEL: what a role runs on is the session pick
| (Main only), else the agent's own model, else its layer, else — for
| L1–L3 and Summary — Main's layer model ("inherited:MAIN"); an empty
| Main refuses to run. This block shows that resolution (the runtime's
| endpoint overview: /api/models' `roles` or /api/models/effective),
| with the provider each role resolves to and the error when it cannot.
| The Options sheet draws the same list in place of a "Main model" row.
*/
export function EffectiveModels({ roles, term = "", compact = false }) {

    const list = Array.isArray(roles) ? roles : [];
    const show = term === "" || "models in effect effective model".includes(term);

    const items = html`<ul class="effective-model-list">
        ${list.map(entry => html`<li
            key=${entry.role}
            class=${`effective-model${entry.model ? "" : " is-unset"}${entry.error ? " is-error" : ""}`}
            data-role=${entry.role}
            title=${entry.error ? entry.error.message : ""}
        >
            <span class="effective-role">${ROLE_LABELS[entry.role] || entry.role}</span>
            <span class="effective-model-name">${entry.model || "not set"}</span>
            <span class="effective-provider">${entry.provider || ""}</span>
            <span class="effective-source" data-source=${entry.model_source || ""}>${SOURCE_LABELS[entry.model_source] || entry.model_source || ""}</span>
            ${entry.error ? html`<span class="badge warn effective-error">${entry.error.code || "error"}</span>` : null}
        </li>`)}
    </ul>`;

    if (compact) {
        return html`<div class="effective-models compact" hidden=${list.length === 0}>${items}</div>`;
    }

    return html`<div class="group effective-models" hidden=${!show || list.length === 0}>
        <h3>models in effect</h3>
        <div class="group-card">
            <p class="section-note">What each role runs on right now: a session pick (Main only) wins, then the agent's own model, then the layer's routing chain or single-model setting. An empty Main refuses to run.</p>
            ${items}
        </div>
    </div>`;
}


/*
| The runtime policy control (UNTIL_DONE), drawn from the store using the
| same .group > .setting row structure as all other settings. Approval mode
| (and plan mode) lives in the composer toolbar.
*/
function PolicyRow({ policy, term, away = false }) {

    const showUntilDone = term === "" || UNTIL_DONE_POLICY_TEXT.includes(term);

    return html`<div class="group runtime-policy-settings" data-hub="runtime" hidden=${!policy || !showUntilDone || away}>
        <h3>runtime policy</h3>
        <div class="group-card">
            <div class="setting policy-row kind-toggle" data-key="UNTIL_DONE" hidden=${!showUntilDone}>
                <div>
                    <div class="setting-title">
                        <span class="label" title="UNTIL_DONE">Until done</span>
                        <span class="src" title="runtime policy">runtime</span>
                    </div>
                    <code class="setting-key">UNTIL_DONE</code>
                    <div class="hint">Keep starting cycles automatically while the plan has open steps.</div>
                </div>
                <${Toggle}
                    checked=${Boolean(policy.autoContinue)}
                    label="until done"
                    onChange=${next => policy.onAutoContinue(next)}
                />
            </div>
        </div>
    </div>`;
}


/*
| props: list, ui {filter}, status Map(key → {kind, message}), catalog
| ({catalog} | {error} | null), policy ({approvalMode, autoContinue,
| onApprovalMode, onAutoContinue} draws the runtime policy rows; null
| leaves them out).
|
| The LLM modal reads top to bottom as: Provider, Layers, Global config,
| then Main / L1 / L2 / L3 / Summary agent configs. The general Settings
| never receives endpoint groups (isLlmSetting splits the list), so only
| its own groups and the policy row are drawn there.
*/
export function SettingsBody({ list, ui, status, catalog, roles = null, agents = null, loading = false, catalogLoading = false, policy, onFilter, onSave, onReset, onClear, onModels, onChangedOnly, onUndo, onAppearance, hub = null, defaultModel = null, providersSetting = null, onHub, onLevel, onDefaultModel, onTheme, onDeleteLocal, onSaveChain, mainModelChain }) {

    const term = ui.filter;

    /* G6-1: first-seen values for "changed only" (secrets excluded, as
       with undo) and the Appearance prefs for the general modal. */
    for (const setting of list) {
        if (!setting.secret && !ui.seen.has(setting.key)) ui.seen.set(setting.key, String(setting.value ?? ""));
    }
    const isChanged = setting => !setting.secret && ui.seen.has(setting.key) &&
        String(setting.value ?? "") !== ui.seen.get(setting.key);
    /* the hub (settings-hub.js, loaded on first open): Basic shows the
       everyday runtime settings only; a tab narrows to its groups */
    const basic = Boolean(hub) && ui.level === "basic";
    const away = id => Boolean(hub) && Boolean(ui.hub) && ui.hub !== id;
    const changed = ui.changedOnly ? list.filter(isChanged) : list;
    const shown = basic ? changed.filter(setting => hub.isBasic(setting)) : changed;
    const APPEARANCE_WORDS = ["appearance", "theme", "light", "dark", "text", "size", "motion", "haptics", "haptic", "compact", "default", "large", "larger", "system", "reduced", "full"];
    const appearanceHit = (term === "" || APPEARANCE_WORDS.some(word => word.includes(term))) && !away("appearance");
    const appearanceApi = (typeof window !== "undefined" && window.StructuredAiAppearance) || null;
    const appearance = appearanceApi ? appearanceApi.get() :
        { textScale: 100, motion: "system", haptics: true };

    /* phase 3: PROVIDERS gets its manager and the layer models their own
       section; every other key stays in its group, unchanged */
    const providers = shown.find(setting => setting.key === "PROVIDERS") || null;
    const layers = providers ? shown.filter(isLayerModelSetting) : [];
    const chains = shown.filter(isModelChain);
    const claimed = new Set([...layers, ...chains]);
    if (providers) claimed.add(providers);

    const generic = shown.filter(setting => !claimed.has(setting));

    /* Global config: everything the layers share, minus the provider's
       own identity and credentials; the five agent configs: their groups,
       minus the same pair (the endpoint comes from PROVIDERS) */
    const global = generic.filter(setting =>
        setting.group === "endpoint" && !PROVIDER_SOURCED.has(setting.key)
    );
    const roleSections = ROLE_GROUPS.map(group =>
        generic.filter(setting => setting.group === group && !LAYER_ENDPOINT_RE.test(setting.key))
    );
    const rest = generic.filter(setting =>
        setting.group !== "endpoint" && !ROLE_GROUPS.includes(setting.group)
    );

    const hasLlmSections = Boolean(providers) || layers.length > 0 || chains.length > 0 ||
        global.length > 0 || roleSections.some(section => section.length > 0);

    const shared = { status, catalog, catalogLoading, term, onSave, onReset, onClear, onModels };

    const groups = groupSettings(rest);
    const groupShown = (name, settings) => !away(hub?.hubOf(name)) &&
        settings.some(setting => settingMatches(setting, term));
    const hasMatch = (policy && !away("runtime") && UNTIL_DONE_POLICY_TEXT.includes(term)) ||
        (defaultModel && hub?.sectionShown("models", ui)) || (appearanceApi && appearanceHit) ||
        hub?.sectionShown("data", ui) || groups.some(([name, settings]) => groupShown(name, settings));
    const rows = html`
        ${policy ? html`<${PolicyRow} policy=${policy} term=${term} away=${away("runtime")} />` : null}
        ${policy && hub ? html`<${hub.DefaultModelRow}
            setting=${defaultModel}
            providers=${providersSetting}
            chainActive=${hasModelChain(mainModelChain)}
            status=${defaultModel ? status.get(defaultModel.key) : null}
            ui=${ui}
            onChoose=${onDefaultModel}
            onModels=${onModels}
        />` : null}
        ${policy && appearanceApi ? html`<div class="group" key="appearance" data-hub="appearance" hidden=${!appearanceHit}>
            <h3>Appearance</h3>
            <div class="group-card">
                ${hub ? html`<${hub.ThemeRow} onTheme=${onTheme} />` : null}
                <div class="setting appearance-row">
                    <div class="setting-title"><span class="label">TEXT_SIZE</span></div>
                    <div class="hint">Scales the app's text; Default follows the device.</div>
                    <${Segmented}
                        label="Text size"
                        value=${String(appearance.textScale)}
                        options=${[{ value: "87", label: "Compact" }, { value: "100", label: "Default" }, { value: "112", label: "Large" }, { value: "125", label: "Larger" }]}
                        onChange=${value => onAppearance({ textScale: Number(value) })}
                    />
                </div>
                <div class="setting appearance-row">
                    <div class="setting-title"><span class="label">MOTION</span></div>
                    <div class="hint">System follows the OS reduced-motion setting.</div>
                    <${Segmented}
                        label="Motion"
                        value=${appearance.motion}
                        options=${[{ value: "system", label: "System" }, { value: "reduced", label: "Reduced" }, { value: "full", label: "Full" }]}
                        onChange=${value => onAppearance({ motion: value })}
                    />
                </div>
                <div class="setting appearance-row">
                    <div class="setting-title"><span class="label">HAPTICS</span></div>
                    <div class="hint">A short vibration on taps and successes, where the device allows it.</div>
                    <label class="settings-tools-changed"><span>${appearance.haptics === false ? "Off" : "On"}</span><${Toggle}
                        checked=${appearance.haptics !== false}
                        label="Interface haptics"
                        onChange=${next => onAppearance({ haptics: next })}
                    /></label>
                </div>
            </div>
        </div>` : null}
        ${policy && hub ? html`<${hub.LocalDataRow} ui=${ui} onDelete=${onDeleteLocal} />` : null}
        ${loading && list.length === 0 ? html`<${SkeletonRows} count=${6} label="Loading settings…" />` : null}
        ${groups.map(([name, settings]) => html`<div
            class="group"
            key=${name}
            data-hub=${hub ? hub.hubOf(name) : undefined}
            hidden=${!groupShown(name, settings)}
        >
            <h3>${name === "workspace" ? "project" : String(name).replace(/\./g, " · ")}</h3>
            <div class="group-card">${settings.map(setting => html`<${Row}
                key=${setting.key}
                setting=${setting}
                status=${status.get(setting.key)}
                catalog=${catalog}
                catalogLoading=${catalogLoading}
                term=${term}
                onSave=${onSave}
                onReset=${onReset}
                onClear=${onClear}
                onModels=${onModels}
            />`)}</div>
        </div>`)}
        ${hub && !loading && !hasMatch ? html`<p class="hint settings-tab-empty">${term || ui.changedOnly ? "No matching settings." : "No settings in this section at this level."}</p>` : null}
    `;

    return html`
        <input
            class="filter"
            type="search"
            placeholder="filter settings and policy"
            defaultValue=${ui.initial || ""}
            onInput=${event => {
                const value = event.currentTarget.value.trim().toLowerCase();
                const strip = event.currentTarget.parentElement.querySelector(".settings-hub-tabs [role=tablist]");
                if (strip && value && ui.hub) strip.scrollLeft = 0;
                onFilter(value);
            }}
        />
        ${hasLlmSections ? html`<${ModelListBanner} catalog=${catalog} catalogLoading=${catalogLoading} onModels=${onModels} />` : null}
        ${hasLlmSections ? html`<div class="llm-sections">
            <${ProvidersSection} setting=${providers} term=${term} />
            <${ModelRoutingSettings} settings=${chains} providers=${providersSetting} status=${status} ui=${ui} term=${term} onSave=${onSaveChain} />
            <${LayersSection}
                layers=${layers}
                agents=${agents}
                status=${status}
                catalog=${catalog}
                catalogLoading=${catalogLoading}
                term=${term}
                onSave=${onSave}
                onReset=${onReset}
                onClear=${onClear}
                onModels=${onModels}
            />
            <${EffectiveModels} roles=${catalog?.catalog?.roles || roles} term=${term} />
            <${ConfigSection}
                title="global config"
                note="Applies to every layer; a value a layer sets of its own overrides it for that layer."
                settings=${global}
                ...${shared}
            />
            ${roleSections.map((settings, index) => html`<${ConfigSection}
                key=${ROLE_GROUPS[index]}
                title=${ROLE_TITLES[ROLE_GROUPS[index]]}
                note="A value set here overrides the global config for this layer."
                settings=${settings}
                ...${shared}
            />`)}
        </div>` : null}
        ${policy && hub ? html`<${hub.HubBar} ui=${ui} onHub=${onHub} onLevel=${onLevel} />` : null}
        <div class="settings-tools">
            <label class="settings-tools-changed"><span>Changed only</span><${Toggle}
                checked=${Boolean(ui.changedOnly)}
                label="Show only settings changed in this session"
                onChange=${onChangedOnly}
            /></label>
            <button
                type="button"
                class="ghost settings-undo"
                disabled=${ui.undo.length === 0}
                title=${ui.undo.length ? `Undo ${ui.undo[ui.undo.length - 1].key}` : "Nothing to undo yet"}
                onClick=${onUndo}
            >Undo${ui.undo.length ? ` (${ui.undo.length})` : ""}</button>
        </div>
        ${policy && hub ? html`<div class="settings-hub-panel" id="settings-tab-panel"
            role="tabpanel" aria-labelledby=${`settings-tab-${ui.hub || "all"}`} tabIndex="0"
        >${rows}</div>` : rows}
    `;
}
