/*
|--------------------------------------------------------------------------
| Model picker
|--------------------------------------------------------------------------
|
| A model setting (Main model, a layer's model…) opens this sheet instead
| of a long <select>: a search box on top and the models under it, filtered
| as each letter is typed. A tap chooses the model and saves it for that
| setting; a Clear action empties it (a layer then inherits Main), and
| Refresh fetches the list from the provider again, showing when the
| list on screen was fetched. On a phone every dialog is a bottom
| sheet (styles/execution.css), from 640px up it is a small dialog.
|
|   - every word typed must appear in the name, in any order, any case
|   - Enter chooses the first match
|   - a name the catalog does not list can still be used ("Use …"), so a
|     provider whose list failed to load is not a dead end
|
| The list is read through `list()` on every draw and redrawn when one of
| `regions` changes, so a catalog that finishes loading while the sheet is
| open fills it in. That redraw waits a microtask: the settings view that
| owns `list()` redraws in the same change and must go first.
*/

import { effect, h, html, render, untracked } from "./dom.js";
import { watch } from "./store.js";
import { modelErrorText } from "../ui/model-errors.js";
import { openDialog } from "./dialog.js";


/* names containing every word of `query` */
export function filterModels(models, query) {

    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const unique = [...new Set((models || []).filter(name => typeof name === "string" && name !== ""))];

    return words.length === 0
        ? unique
        : unique.filter(name => words.every(word => name.toLowerCase().includes(word)));
}


/* every word in `query` appears in `${groupName} ${model}` (any order, any case) */
function groupMatches(group, query) {

    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);

    if (words.length === 0) return group.models;

    return group.models.filter(model =>
        words.every(word => `${group.name} ${model}`.toLowerCase().includes(word))
    );
}


/* a provider group with no models yet: loading, failed (why, and Retry), or empty */
function GroupState({ group, picker }) {

    if (group.error) {
        return html`<span class="model-picker-group-state is-error" role="status">
            ${modelErrorText(group.error, group.errorKind, "Could not load this provider's models")}
            ${picker.onRefresh ? html`<button type="button" class="ghost model-picker-group-retry" onClick=${() => picker.refresh()}>Retry</button>` : null}
        </span>`;
    }

    return html`<span class="model-picker-group-state" role="status">${group.loading ? "Loading models…" : "This provider lists no models."}</span>`;
}


function PickerBody({ picker }) {

    const { models = [], loading = false, error = null, errorKind = null, fetchedAt = null } = picker.list() || {};
    const typed = picker.query.trim();
    const rawGroups = picker.groups ? picker.groups() : null;
    const grouped = Array.isArray(rawGroups) && rawGroups.length > 0;
    const matches = filterModels(models, picker.query);
    const offered = grouped
        ? rawGroups.flatMap(group => group.models.map(name => withPrefix(group, name)))
        : models;
    const custom = typed !== "" && !offered.includes(typed);
    const customOffers = custom ? customValues(grouped ? rawGroups : [], typed) : [];

    const visibleGroups = grouped
        ? rawGroups
            .map(group => ({ ...group, models: groupMatches(group, picker.query) }))
            .filter(group => group.models.length > 0 || typed === "")
        : [];

    const groupedCount = visibleGroups.reduce((sum, group) => sum + group.models.length, 0);
    const shownCount = grouped ? groupedCount : matches.length;

    const groupsLoading = grouped && rawGroups.every(group => group.models.length === 0 && group.loading);

    const note = error
        ? modelErrorText(error, errorKind, "Could not load the model list")
        : (loading && models.length === 0 && !grouped) || groupsLoading
            ? "Loading models…"
            : shownCount === 0 && !custom
                ? "No model matches."
                : `${shownCount} model${shownCount === 1 ? "" : "s"}`;

    /* Enter picks the first offer: a grouped one by its full id/model value */
    const firstOffer = grouped
        ? visibleGroups.length && visibleGroups[0].models.length
            ? withPrefix(visibleGroups[0], visibleGroups[0].models[0])
            : null
        : matches[0] || (custom ? typed : null);
    const enterPick = firstOffer || (customOffers.length === 1 ? customOffers[0] : null);

    return html`<div class="model-picker">
        <input
            type="search"
            class="model-picker-search"
            placeholder="Search models"
            aria-label="Search models"
            autocomplete="off"
            autocapitalize="off"
            spellcheck=${false}
            value=${picker.query}
            onInput=${event => picker.search(event.currentTarget.value)}
            onKeyDown=${event => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (enterPick) picker.choose(enterPick);
            }}
        />
        <div class="model-picker-status">
            <p class=${`model-picker-note${error ? " is-error" : ""}`} role="status" aria-live="polite">${note}${fetchedAt && !error ? html`<span class="model-picker-fetched">${` · fetched ${fetchedLabel(fetchedAt)}`}</span>` : null}</p>
            ${picker.onRefresh ? html`<button
                type="button"
                class="ghost model-picker-refresh"
                title="Fetch the model list from the provider again"
                disabled=${Boolean(loading)}
                onClick=${() => picker.refresh()}
            >${loading ? "Refreshing…" : error ? "Retry" : "Refresh"}</button>` : null}
        </div>
        <ul class="model-picker-list" role="listbox" aria-label="Models">
            ${grouped
                ? visibleGroups.map(group => html`<li key=${group.name} role="presentation" class="model-picker-group">
                    <span class="model-picker-group-name">${group.name}</span>
                    ${group.test ? html`<span class=${`model-picker-group-latency${group.test.ok ? "" : " is-error"}`} title="the provider's last Test in LLM settings">
                        ${group.test.ok ? `last test ${group.test.ms} ms` : "last test failed"}
                    </span>` : null}
                    ${group.models.length === 0 ? html`<${GroupState} group=${group} picker=${picker} />` : null}
                </li>
                ${group.models.map(name => {
                    const value = withPrefix(group, name);
                    return html`<li key=${`${group.name}/${name}`} role="presentation">
                        <button
                            type="button"
                            role="option"
                            class="model-option"
                            aria-selected=${value === picker.current ? "true" : "false"}
                            onClick=${() => picker.choose(value)}
                        >${name}</button>
                    </li>`;
                })}`)
                : matches.map(name => html`<li key=${name} role="presentation">
                    <button
                        type="button"
                        role="option"
                        class="model-option"
                        aria-selected=${name === picker.current ? "true" : "false"}
                        onClick=${() => picker.choose(name)}
                    >${name}</button>
                </li>`)}
            ${customOffers.map(value => html`<li key=${`__custom:${value}`} role="presentation">
                <button type="button" role="option" class="model-option model-option-custom" aria-selected="false" onClick=${() => picker.choose(value)}>
                    ${`Use “${value}”`}
                </button>
            </li>`)}
        </ul>
        ${picker.onClear && picker.current ? html`<button
            type="button"
            class="model-picker-clear"
            onClick=${() => picker.clear()}
        >${picker.clearLabel || "Clear model"}</button>` : null}
    </div>`;
}


/* "12:03:07" for a fetch today, the date and time otherwise */
export function fetchedLabel(iso) {

    const at = new Date(iso);

    if (Number.isNaN(at.getTime())) return "";

    const today = new Date().toDateString() === at.toDateString();

    return today ? at.toLocaleTimeString() : at.toLocaleString();
}


/*
| A typed name the lists lack (PROV-1): with provider groups it is always
| offered as `id/name`, once per provider, unless it already starts with
| a provider id — a grouped picker never saves a bare name. Without
| provider groups (no PROVIDERS: the operator's own endpoint) it is kept.
*/
export function customValues(groups, typed) {

    const prefixes = [...new Set((groups || []).map(group => group.prefix).filter(Boolean))];

    if (!typed) return [];
    if (prefixes.length === 0) return [typed];
    if (prefixes.some(prefix => typed.startsWith(`${prefix}/`) && typed.length > prefix.length + 1)) return [typed];

    return prefixes.map(prefix => `${prefix}/${typed}`);
}


/* the value a group's model saves as: `id/model` (a group without a prefix keeps the plain name) */
function withPrefix(group, name) {

    return group.prefix ? `${group.prefix}/${name}` : name;
}


/*
| title    the setting's friendly name
| current  the model it has now
| list     () => ({ models, loading, error })
| groups   () => [{ name, prefix, models }] — grouped under provider
|          names (phase 3); null/undefined keeps the flat list
| regions  store regions whose change redraws the list
| onChoose (name) => void   (the group's `id/model` value when grouped)
| onClear  () => void       shown as a footer action; empties the setting
| clearLabel  the footer action's text ("Clear — inherit Main" for a layer)
| onRefresh () => void      fetches the list again now (skips the caches);
|                           list().fetchedAt says when the shown list was fetched
*/
export function openModelPicker({ title, current = "", list, groups = null, regions = [], onChoose, onClear = null, clearLabel = null, onRefresh = null }) {

    const container = document.createElement("div");
    container.className = "model-picker-content";

    let stop = () => {};
    let open = true;

    const handle = openDialog({
        title: title || "Model",
        subtitle: current ? `Now: ${current}` : "No model chosen yet",
        size: "small",
        className: "model-picker-modal",
        body: container,
        onClose: () => {
            open = false;
            stop();
            render(null, container);
        }
    });

    const picker = {
        query: "",
        current,
        list,
        groups: typeof groups === "function" ? groups : null,
        onClear,
        clearLabel,
        onRefresh,
        refresh() {
            onRefresh();
            draw();
        },
        search(value) {
            picker.query = value;
            draw();
        },
        choose(name) {
            handle.close("chosen");
            onChoose(name);
        },
        clear() {
            handle.close("cleared");
            onClear();
        }
    };

    const draw = () => { if (open) render(h(PickerBody, { picker }), container); };

    draw();
    stop = effect(() => {
        for (const name of regions) watch(name);
        untracked(() => queueMicrotask(draw));
    });

    /* the search box, not the dialog's close button, takes the focus */
    container.querySelector(".model-picker-search")?.focus();

    return handle;
}
