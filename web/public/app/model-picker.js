/*
|--------------------------------------------------------------------------
| Model picker
|--------------------------------------------------------------------------
|
| A model setting (Agent model, Main model, a layer's model…) opens this
| sheet instead of a long <select>: a search box on top and the models
| under it, filtered as each letter is typed. A tap chooses the model and
| saves it for that setting. On a phone every dialog is a bottom sheet
| (styles/execution.css), from 640px up it is a small dialog.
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


/* names containing every word of `query` */
export function filterModels(models, query) {

    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const unique = [...new Set((models || []).filter(name => typeof name === "string" && name !== ""))];

    return words.length === 0
        ? unique
        : unique.filter(name => words.every(word => name.toLowerCase().includes(word)));
}


function PickerBody({ picker }) {

    const { models = [], loading = false, error = null } = picker.list() || {};
    const typed = picker.query.trim();
    const matches = filterModels(models, picker.query);
    const custom = typed !== "" && !models.includes(typed);

    const note = error
        ? `Could not load the model list: ${error}`
        : loading && models.length === 0
            ? "Loading models…"
            : matches.length === 0 && !custom
                ? "No model matches."
                : `${matches.length} model${matches.length === 1 ? "" : "s"}`;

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
                const first = matches[0] || (custom ? typed : null);
                if (first) picker.choose(first);
            }}
        />
        <p class=${`model-picker-note${error ? " is-error" : ""}`} role="status" aria-live="polite">${note}</p>
        <ul class="model-picker-list" role="listbox" aria-label="Models">
            ${matches.map(name => html`<li key=${name} role="presentation">
                <button
                    type="button"
                    role="option"
                    class="model-option"
                    aria-selected=${name === picker.current ? "true" : "false"}
                    onClick=${() => picker.choose(name)}
                >${name}</button>
            </li>`)}
            ${custom ? html`<li key="__custom" role="presentation">
                <button type="button" role="option" class="model-option model-option-custom" aria-selected="false" onClick=${() => picker.choose(typed)}>
                    ${`Use “${typed}”`}
                </button>
            </li>` : null}
        </ul>
    </div>`;
}


/*
| title    the setting's friendly name
| current  the model it has now
| list     () => ({ models, loading, error })
| regions  store regions whose change redraws the list
| onChoose (name) => void
*/
export function openModelPicker({ title, current = "", list, regions = [], onChoose }) {

    const container = document.createElement("div");
    container.className = "model-picker-content";

    let stop = () => {};
    let open = true;

    const handle = Modal.open({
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
        search(value) {
            picker.query = value;
            draw();
        },
        choose(name) {
            handle.close("chosen");
            onChoose(name);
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
