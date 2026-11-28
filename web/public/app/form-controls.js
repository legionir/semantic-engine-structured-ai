/*
|--------------------------------------------------------------------------
| Form controls
|--------------------------------------------------------------------------
|
| The three controls the settings, the LLM settings and the Options sheet
| draw instead of a <select> where the choice is small:
|
|   Toggle      an on / off switch (role=switch) for a boolean
|   Segmented   a row of tabs (role=radiogroup) for two to four short
|               values, the chosen one raised
|   RadioCards  a column of cards (role=radiogroup) for up to eight
|               values, each with a round mark, the chosen one outlined
|
| Arrow keys move the choice inside a radio group, as in a native group;
| Space and Enter press the focused option. `pickControl` says which
| control a list of values gets (a long list stays a <select>).
|
| enhanceSelect() puts a Segmented row in front of an existing <select>
| (the composer's Effort) and keeps the two in step: the select stays the
| source of truth that the rest of the console reads and writes.
*/

import { html, render } from "./dom.js";


/* how many values, and how long, still fit each control */
const limits = Object.freeze({ segments: 5, segmentLabel: 9, cards: 10 });


/* "segmented" | "cards" | "select" for a list of values */
export function pickControl(values) {

    const list = (values || []).map(value => String(value));

    if (list.length < 2) return "select";

    if (list.length <= limits.segments && list.every(value => value.length <= limits.segmentLabel)) {
        return "segmented";
    }

    return list.length <= limits.cards ? "cards" : "select";
}


export function Toggle({ checked, disabled = false, label, onChange, className = "" }) {

    return html`<button
        type="button"
        role="switch"
        class=${`toggle ${className}`.trim()}
        aria-checked=${checked ? "true" : "false"}
        aria-label=${label}
        disabled=${Boolean(disabled)}
        onClick=${() => onChange(!checked)}
    ><span class="toggle-knob" aria-hidden="true"></span></button>`;
}


/* ArrowLeft/Up and ArrowRight/Down choose the previous / next option */
function moveChoice(event, options, value, onChange) {

    const step =
        event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1
                : 0;

    if (step === 0 || options.length === 0) return;

    event.preventDefault();

    const rtl = event.currentTarget.closest?.("[dir=rtl]") && (event.key === "ArrowLeft" || event.key === "ArrowRight");
    const index = options.findIndex(option => option.value === value);
    const next = options[(index + (rtl ? -step : step) + options.length) % options.length];

    onChange(next.value);

    /* focus follows the choice once it is drawn */
    const group = event.currentTarget;
    setTimeout(() => group.querySelector?.('[aria-checked="true"]')?.focus?.(), 0);
}


function normalize(options) {

    return options.map(option => (typeof option === "object" && option !== null
        ? { ...option, value: String(option.value) }
        : { value: String(option), label: String(option) }));
}


export function Segmented({ value, options, disabled = false, label, onChange, className = "" }) {

    const list = normalize(options);
    const current = String(value ?? "");

    return html`<div
        role="radiogroup"
        class=${`segmented ${className}`.trim()}
        aria-label=${label}
        onKeyDown=${event => !disabled && moveChoice(event, list, current, onChange)}
    >
        ${list.map(option => html`<button
            type="button"
            role="radio"
            key=${option.value}
            class="segment"
            aria-checked=${option.value === current ? "true" : "false"}
            tabindex=${option.value === current || (!list.some(item => item.value === current) && option === list[0]) ? "0" : "-1"}
            title=${option.title || undefined}
            disabled=${Boolean(disabled)}
            onClick=${() => option.value !== current && onChange(option.value)}
        >${option.label ?? option.value}</button>`)}
    </div>`;
}


export function RadioCards({ value, options, disabled = false, label, onChange, className = "" }) {

    const list = normalize(options);
    const current = String(value ?? "");

    return html`<div
        role="radiogroup"
        class=${`radio-cards ${className}`.trim()}
        aria-label=${label}
        onKeyDown=${event => !disabled && moveChoice(event, list, current, onChange)}
    >
        ${list.map(option => html`<button
            type="button"
            role="radio"
            key=${option.value}
            class="radio-card"
            aria-checked=${option.value === current ? "true" : "false"}
            tabindex=${option.value === current || (!list.some(item => item.value === current) && option === list[0]) ? "0" : "-1"}
            disabled=${Boolean(disabled)}
            onClick=${() => option.value !== current && onChange(option.value)}
        >
            <span class="radio-mark" aria-hidden="true"></span>
            <span class="radio-text">
                <span class="radio-title">${option.label ?? option.value}</span>
                ${option.detail ? html`<span class="radio-detail">${option.detail}</span>` : null}
            </span>
            ${option.pill ? html`<span class="radio-pill">${option.pill}</span>` : null}
        </button>`)}
    </div>`;
}


/*
| A Segmented row drawn in front of `select`, which is then hidden from
| sight (not from the tests and the code that read its value). Choosing a
| tab sets the select and fires its change event; a change made anywhere
| else (a template, /effort) redraws the row.
*/
export function enhanceSelect(select, { label = select.getAttribute("aria-label") || "", labels = {} } = {}) {

    if (!select || select.dataset.segmented === "true") return () => {};

    const host = document.createElement("div");
    host.className = "segmented-host";
    select.dataset.segmented = "true";
    select.classList.add("segmented-source");
    select.before(host);

    const options = () => [...select.options].map(option => ({
        value: option.value,
        label: labels[option.value] || option.textContent
    }));

    const draw = () => render(html`<${Segmented}
        value=${select.value}
        options=${options()}
        label=${label}
        disabled=${select.disabled}
        onChange=${next => {
            select.value = next;
            select.dispatchEvent(new Event("change", { bubbles: true }));
        }}
    />`, host);

    select.addEventListener("change", draw);
    draw();

    return () => {
        select.removeEventListener("change", draw);
        render(null, host);
        host.remove();
        select.classList.remove("segmented-source");
        delete select.dataset.segmented;
    };
}
