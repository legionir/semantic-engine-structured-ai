/*
|--------------------------------------------------------------------------
| Home chat: composer (UI-1.3)
|--------------------------------------------------------------------------
|
| The floating composer: a textarea that grows with its content, attached
| files, the model picker and send. `hugViewport` keeps the composer
| above the on-screen keyboard on phones (visualViewport), with the
| `interactive-widget=resizes-content` meta as the fallback path.
|--------------------------------------------------------------------------
*/

import { syncDirection } from "../app/direction.js";
import { html, bytes } from "./api.js";


export function modelValue(group, name) {

    return group.prefix ? `${group.prefix}/${name}` : name;
}


function ModelPicker({ model, modelGroups, onModelChange }) {

    const groups = (modelGroups || []).filter(group => (group.models || []).length > 0);
    /* a provider whose list failed says so instead of vanishing */
    const failed = (modelGroups || []).filter(group => (group.models || []).length === 0 && group.error);
    /* a saved choice whose provider disappeared stays selectable */
    const known = new Set(groups.flatMap(group => group.models.map(name => modelValue(group, name))));
    const stray = model && !known.has(model) ? [model] : [];

    return html`
        <select class="chat-model" aria-label="Model" title="Model for this chat"
            value=${model}
            onChange=${event => onModelChange(event.currentTarget.value)}>
            <option value="">Auto</option>
            ${stray.map(name => html`<option value=${name}>${name}</option>`)}
            ${groups.map(group => html`
                <optgroup key=${group.name} label=${group.name}>
                    ${group.models.map(name => html`<option value=${modelValue(group, name)}>${name}</option>`)}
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
            <label class="chat-tool attach" title="Attach images or text files">
                <span class="visually-hidden">Attach files</span>
                <input type="file" multiple hidden onChange=${event => { onAddFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
            </label>
            <button type="submit" class="chat-tool send" title="Send" aria-label="Send" disabled=${sending}></button>
        </form>`;
}


/*
| Keyboard hug: with the keyboard open, `window.innerHeight - the visual
| viewport's height` is the strip the keyboard covers; the composer moves
| up by exactly that (a browser without visualViewport, or one honouring
| interactive-widget=resizes-content, reports an inset of 0).
*/
export function hugViewport(element) {

    const viewport = globalThis.visualViewport;

    if (!viewport || !element) return () => {};

    const apply = () => {
        const inset = Math.max(0, Math.round(globalThis.innerHeight - viewport.height - viewport.offsetTop));
        element.style.setProperty("--kb", `${inset}px`);
    };

    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);

    return () => {
        viewport.removeEventListener("resize", apply);
        viewport.removeEventListener("scroll", apply);
    };
}
