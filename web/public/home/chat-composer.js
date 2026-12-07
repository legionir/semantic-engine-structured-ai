/*
|--------------------------------------------------------------------------
| Home chat: composer (UI-1.3)
|--------------------------------------------------------------------------
|
| The floating composer: a textarea that grows with its content, attached
| files, the model picker and send. `hugViewport` keeps the composer
| above the on-screen keyboard on phones (visualViewport), with the
| `interactive-widget=resizes-content` meta as the fallback path. Attach
| is a real button (keyboard reachable) that opens the hidden file input.
|--------------------------------------------------------------------------
*/

import { syncDirection } from "../app/direction.js";
import { html, bytes } from "./api.js";
import { modelValue, checkModelChoice, strayLabel } from "./chat-models.js";


export { modelValue };


function ModelPicker({ model, modelGroups, onModelChange }) {

    const groups = (modelGroups || []).filter(group => (group.models || []).length > 0);
    /* a provider whose list failed says so instead of vanishing */
    const failed = (modelGroups || []).filter(group => (group.models || []).length === 0 && group.error);
    /* a saved choice no group lists stays selectable, marked so it never
       reads like the listed option of the same name (chat-models.js) */
    const check = model && modelGroups ? checkModelChoice(model, modelGroups) : null;
    const known = new Set(groups.flatMap(group => group.models.map(name => modelValue(group, name))));
    const stray = model && !known.has(model)
        ? [{ value: model, label: check && check.status === "stray" ? strayLabel(check) : `⚠ ${model} (not in any provider)` }]
        : [];

    return html`
        <select class="chat-model" aria-label="Model" title=${model ? `Model for this chat: ${model}` : "Model for this chat"}
            value=${model}
            onChange=${event => onModelChange(event.currentTarget.value)}>
            <option value="">Auto</option>
            ${stray.map(option => html`<option class="chat-model-stray" value=${option.value} title=${option.value}>${option.label}</option>`)}
            ${groups.map(group => html`
                <optgroup key=${group.name} label=${group.name}>
                    ${group.models.map(name => html`<option value=${modelValue(group, name)} title=${modelValue(group, name)}>${name}</option>`)}
                </optgroup>`)}
            ${failed.map(group => html`<option key=${`error-${group.name}`} disabled value="">${`${group.name}: list unavailable`}</option>`)}
            <option value="__refresh_models__">↻ Refresh model list</option>
        </select>`;
}


/* the textarea grows with its content, up to the CSS cap */
function autogrow(event) {

    const area = event.currentTarget;

    if (!(area.scrollHeight > 0)) return;

    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 180)}px`;
}


export function Composer({ sending, error, files, model, modelGroups, suggestions, onSend, onRetry, onRemoveFile, onModelChange, onAddFiles, onKeyDown, onPaste }) {

    return html`
        ${error && html`
            <p class="chat-error" role="alert">${error}
                ${onRetry && html`<button type="button" class="chat-retry" onClick=${onRetry}>Retry</button>`}
            </p>`}

        ${files.length > 0 && html`
            <ul class="chat-files chat-draft-files" aria-label="Files to send">
                ${files.map((file, index) => html`
                    <li class="chat-file">${file.name} <span>${bytes(file.size)}</span>
                        <button type="button" class="chat-file-remove" aria-label=${`Remove ${file.name}`}
                            onClick=${() => onRemoveFile(index)}>×</button>
                    </li>`)}
            </ul>`}

        <form class="chat-composer" onSubmit=${event => {
            event.preventDefault();
            const area = event.currentTarget.querySelector("textarea");
            onSend(area.value, area);
        }}>
            ${suggestions && suggestions.length > 0 && html`
                <div class="chat-suggestions" role="group" aria-label="Starter prompts">
                    ${suggestions.map(text => html`
                        <button type="button" key=${text} class="s-chip" onClick=${() => onSend(text)}>${text}</button>`)}
                </div>`}
            <textarea class="chat-input" rows="2" placeholder="Message the model…" aria-label="Message"
                onInput=${event => { syncDirection(event.currentTarget); autogrow(event); }}
                onKeyDown=${onKeyDown} onPaste=${onPaste}></textarea>
            <${ModelPicker} model=${model} modelGroups=${modelGroups} onModelChange=${onModelChange} />
            <button type="button" class="chat-tool attach" title="Attach images or text files" aria-label="Attach files"
                onClick=${event => event.currentTarget.parentElement?.querySelector(".chat-file-input")?.click()}></button>
            <input type="file" multiple hidden class="chat-file-input" tabindex="-1" aria-hidden="true"
                onChange=${event => { onAddFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
            <button type="submit" class="chat-tool send" title="Send" aria-label="Send" disabled=${sending}></button>
        </form>`;
}


/*
| Keyboard hug: with the keyboard open, `window.innerHeight - the visual
| viewport's height` is the strip the keyboard covers. It is published as
| --kb on the element (and `data-kb="open"` while it is non-zero); the CSS
| turns it into bottom padding of the chat column, a real layout change,
| so the message list shrinks and its newest message stays above the
| composer instead of the composer being drawn over it. `onChange(inset)`
| runs when the inset changes, for the caller to keep the list at its end.
| A browser without visualViewport, or one honouring
| interactive-widget=resizes-content, reports an inset of 0.
| Returns the function that removes the listeners.
*/
export function hugViewport(element, onChange = null) {

    const viewport = globalThis.visualViewport;

    if (!viewport || !element) return () => {};

    let last = null;

    const apply = () => {
        const inset = Math.max(0, Math.round(globalThis.innerHeight - viewport.height - viewport.offsetTop));
        if (inset === last) return;
        last = inset;
        element.style.setProperty("--kb", `${inset}px`);
        if (inset > 0) element.setAttribute("data-kb", "open");
        else element.removeAttribute("data-kb");
        globalThis.document?.body?.classList.toggle("kb-open", inset > 0);
        if (onChange) onChange(inset);
    };

    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);

    return () => {
        viewport.removeEventListener("resize", apply);
        viewport.removeEventListener("scroll", apply);
        element.style.removeProperty("--kb");
        element.removeAttribute("data-kb");
        globalThis.document?.body?.classList.remove("kb-open");
    };
}
