/*
|--------------------------------------------------------------------------
| Options sheet (phones)
|--------------------------------------------------------------------------
|
| On phones the composer's Options button opens a bottom sheet (a modal,
| which is a sheet under 640px) instead of unfolding a row under the box:
|
|   This task        effort, dollar cap, raw responses — the composer's own
|                    controls, moved into the sheet while it is open and
|                    back when it closes, so their values and listeners stay
|   Discussion       the multi-agent discussion (its composer button is
|                    hidden on phones)
|   Quick settings   auto-continue and a few of the most changed settings
|                    and LLM settings, saved like the full dialogs save them
|   All settings,    the full dialogs
|   LLM settings
|
| From 640px up the Options button is not shown and the row stays inline.
*/

import { state, touch } from "./store.js";
import { html, mount } from "./dom.js";
import { el } from "./console-core.js";
import { isModelSetting, Row } from "./settings-view.js";
import { enhanceSelect, Toggle } from "./form-controls.js";
import {
    changeAutoContinue,
    loadModelCatalog,
    loadSettings,
    openLlmSettings,
    openSettings,
    resetSetting,
    saveSetting
} from "./settings-controller.js";


/* the settings people change most, in the order the sheet shows them */
export const QUICK_SETTINGS = Object.freeze([
    { key: "AGENT_PROVIDER", label: "Provider" },
    { key: "ENDPOINT_MAIN_MODEL", label: "Main model" },
    { key: "MAX_ITERATIONS", label: "Max iterations" },
    { key: "MODEL_IMAGE_INPUT", label: "Image input" }
]);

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

    return html`<div class="quick-settings settings"><div class="group-card">
        <${AutoContinueRow} />
        ${rows.map(item => html`<${Row}
            key=${item.key}
            setting=${byKey.get(item.key)}
            label=${item.label}
            status=${state.settingsStatus.get(item.key)}
            catalog=${state.modelCatalogResult}
            catalogLoading=${state.modelCatalogLoading}
            onSave=${saveSetting}
            onReset=${resetSetting}
            onClear=${() => {}}
        />`)}
        </div>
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
        sheetButton("Discussion", "ghost options-sheet-discussion", leaveFor(() => el("discussionButton")?.click())),
        section("Quick settings", quickHost)
    );

    const handle = Modal.open({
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
        const wantsModels = QUICK_SETTINGS.some(item => isModelSetting({ key: item.key }) && state.settings.some(setting => setting.key === item.key));
        if (wantsModels) loadModelCatalog().catch(() => {});
        touch("settings");
    });

    return handle;
}


export function initOptionsSheet() {

    /* the effort is a row of tabs, here and in the sheet (the select stays its value) */
    enhanceSelect(el("taskEffort"), { label: "Reasoning effort", labels: { xhigh: "x-high" } });
    el("composerOptionsToggle")?.addEventListener("click", openOptionsSheet);
}
