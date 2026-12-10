/*
|--------------------------------------------------------------------------
| Options sheet
|--------------------------------------------------------------------------
|
| The composer's Options icon (beside the box, with Run and Attach) opens
| this dialog, a bottom sheet under 640px:
|
|   This task        effort, dollar cap, raw responses — the composer's own
|                    controls, moved into the sheet while it is open and
|                    back when it closes, so their values and listeners stay
|   Quick settings   auto-continue, the models in effect (one line per
|                    role: the effective model, where it comes from —
|                    layer, inherited from Main, this session — and its
|                    provider; tapping a role opens its model picker,
|                    whose Clear really empties the layer) and a few of
|                    the most changed settings, saved like the full
|                    dialogs save them; plain rows of the sheet
|   All settings,    the full dialogs
|   LLM settings
*/

import { state, touch } from "./store.js";
import { html, mount } from "./dom.js";
import { el } from "./console-core.js";
import { isModelSetting, ModelControl, Row } from "./settings-view.js";
import { EffectiveModels } from "./settings-body.js";
import { enhanceSelect, Toggle } from "./form-controls.js";
import {
    changeAutoContinue,
    clearSetting,
    loadEffectiveModels,
    loadModelCatalog,
    loadSettings,
    openLlmSettings,
    openSettings,
    resetSetting,
    saveSetting
} from "./settings-controller.js";
import { openDialog } from "./dialog.js";


/* the settings people change most, in the order the sheet shows them.
   There is no "Main model" row any more: the models-in-effect list
   below replaces it (it shows every role, its source and provider, and
   opens the same picker per role). */
export const QUICK_SETTINGS = Object.freeze([
    { key: "MAX_ITERATIONS", label: "Max iterations" },
    { key: "MODEL_IMAGE_INPUT", label: "Image input" }
]);

const ROLE_NAMES = Object.freeze({ MAIN: "Main", L1: "L1", L2: "L2", L3: "L3", SUMMARY: "Summary" });
const SOURCE_NAMES = Object.freeze({ console: "this session", agent: "agent", layer: "layer", "inherited:MAIN": "inherited from Main" });


/*
| One line per role: what it runs on now (the runtime's overview), where
| that comes from, and the role's own layer picker. An empty layer shows
| the model it inherits; the picker's Clear saves the layer as empty, so
| the role inherits again (Main: refuses to run until a model is set).
*/
function EffectiveModelRows({ byKey }) {

    const roles = state.modelRoles || state.modelCatalogResult?.catalog?.roles || null;

    if (!Array.isArray(roles) || roles.length === 0) {
        return html`<${EffectiveModels} roles=${[]} compact=${true} />`;
    }

    return html`<div class="setting effective-models-row" data-key="EFFECTIVE_MODELS">
        <div>
            <div class="setting-title"><span class="label">Models in effect</span></div>
            <div class="hint">What each role runs on now. Tap a role to pick its model; Clear lets L1–L3 and Summary inherit Main.</div>
        </div>
        <ul class="effective-model-list">
            ${roles.map(entry => {
                const setting = byKey.get(`ENDPOINT_${entry.role}_MODEL`);
                const shown = entry.model
                    ? `${entry.model_ref || entry.model}${entry.model_source === "inherited:MAIN" ? " (inherited)" : ""}`
                    : "not set";
                return html`<li
                    key=${entry.role}
                    class=${`effective-model${entry.model ? "" : " is-unset"}${entry.error ? " is-error" : ""}`}
                    data-role=${entry.role}
                    title=${entry.error ? entry.error.message : ""}
                >
                    <span class="effective-role">${ROLE_NAMES[entry.role] || entry.role}</span>
                    ${setting
                        ? html`<${ModelControl}
                            setting=${setting}
                            label=${`${ROLE_NAMES[entry.role] || entry.role} model`}
                            placeholder=${shown}
                            choose=${value => saveSetting(setting, { value: String(value) }).then(loadEffectiveModels)}
                            onClear=${target => clearSetting(target).then(loadEffectiveModels)}
                            onModels=${options => loadModelCatalog(options).catch(() => {})}
                        />`
                        : html`<span class="effective-model-name">${shown}</span>`}
                    <span class="effective-source" data-source=${entry.model_source || ""}>${SOURCE_NAMES[entry.model_source] || entry.model_source || ""}</span>
                    <span class="effective-provider">${entry.provider || ""}</span>
                    ${entry.error ? html`<span class="badge warn effective-error">${entry.error.code || "error"}</span>` : null}
                </li>`;
            })}
        </ul>
    </div>`;
}

let sheet = null;


export function isOptionsSheetOpen() {

    return Boolean(sheet && sheet.isOpen());
}


function AutoContinueRow() {

    return html`<div class="setting policy-row kind-toggle quick-auto-continue" data-key="AUTO_CONTINUE">
        <div>
            <div class="setting-title"><span class="label">Auto-continue</span></div>
            <div class="hint">Keep starting cycles while the plan has open steps.</div>
        </div>
        <${Toggle}
            checked=${Boolean(state.autoContinue)}
            label="Auto-continue"
            onChange=${next => changeAutoContinue(next)}
        />
    </div>`;
}


export function QuickSettings() {

    const byKey = new Map(state.settings.map(setting => [setting.key, setting]));
    const rows = QUICK_SETTINGS.filter(item => byKey.has(item.key));

    return html`<div class="quick-settings settings">
        <${AutoContinueRow} />
        <${EffectiveModelRows} byKey=${byKey} />
        ${rows.map(item => html`<${Row}
            key=${item.key}
            setting=${byKey.get(item.key)}
            label=${item.label}
            status=${state.settingsStatus.get(item.key)}
            catalog=${state.modelCatalogResult}
            catalogLoading=${state.modelCatalogLoading}
            onSave=${saveSetting}
            onReset=${resetSetting}
            onClear=${clearSetting}
            onModels=${options => loadModelCatalog(options).catch(() => {})}
        />`)}
        ${rows.length === 0 && !state.settingsLoading
            ? html`<p class="muted quick-settings-note">The other settings need the admin token.</p>`
            : null}
    </div>`;
}


function sheetButton(label, className, onClick) {

    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", onClick);

    return button;
}


function section(title, ...children) {

    const block = document.createElement("section");
    block.className = "options-sheet-section";

    const heading = document.createElement("h3");
    heading.textContent = title;
    block.append(heading, ...children);

    return block;
}


export function openOptionsSheet() {

    if (isOptionsSheetOpen()) return sheet;

    const runOptions = el("runOptions");
    const home = runOptions?.parentElement || null;
    const toggle = el("composerOptionsToggle");
    const quickHost = document.createElement("div");
    let disposeQuick = () => {};

    /* leave first, then open: the next dialog is not stacked on the sheet */
    const leaveFor = open => () => {
        sheet?.close("navigate");
        open();
    };

    const body = document.createElement("div");
    body.className = "options-sheet-body";
    body.append(
        section("This task", ...(runOptions ? [runOptions] : [])),
        section("Quick settings", quickHost)
    );

    const handle = openDialog({
        title: "Options",
        size: "medium",
        className: "options-sheet",
        body,
        footer: Modal.row(
            sheetButton("All settings", "ghost", leaveFor(openSettings)),
            sheetButton("LLM settings", "ghost", leaveFor(openLlmSettings))
        ),
        onClose: () => {
            disposeQuick();
            if (runOptions && home) home.append(runOptions);
            toggle?.setAttribute("aria-expanded", "false");
            if (sheet === handle) sheet = null;
        }
    });

    sheet = handle;
    toggle?.setAttribute("aria-expanded", "true");

    disposeQuick = mount(quickHost, QuickSettings, ["settings", "header"]);

    void loadSettings().then(() => {
        if (sheet !== handle) return;
        const wantsModels = state.settings.some(setting => /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL$/.test(setting.key)) ||
            QUICK_SETTINGS.some(item => isModelSetting({ key: item.key }) && state.settings.some(setting => setting.key === item.key));
        if (wantsModels) {
            void loadEffectiveModels();
            loadModelCatalog().catch(() => {});
        }
        touch("settings");
    });

    return handle;
}


export function initOptionsSheet() {

    /* the effort is a row of tabs, here and in the sheet (the select stays its value) */
    enhanceSelect(el("taskEffort"), { label: "Reasoning effort", labels: { xhigh: "x-high" } });
    el("composerOptionsToggle")?.addEventListener("click", openOptionsSheet);
}
