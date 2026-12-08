/*
|--------------------------------------------------------------------------
| Home chat: composer (UI-1.3)
|--------------------------------------------------------------------------
|
| The floating composer: attach | a one-line textarea that grows with its
| content | send. The model is a chip in the chat header (HC-1), so the
| message box keeps the row. `hugViewport` keeps the composer
| above the on-screen keyboard on phones (visualViewport), with the
| `interactive-widget=resizes-content` meta as the fallback path. Attach
| is a real button (keyboard reachable) that opens the hidden file input.
|--------------------------------------------------------------------------
*/

import { html, bytes } from "./api.js";
import { modelValue } from "./chat-models.js";


export { modelValue };


/* the textarea grows with its content, up to the CSS cap */
function autogrow(event) {

    const area = event.currentTarget;

    if (!(area.scrollHeight > 0)) return;

    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 180)}px`;
}


/*
| HC-4: the draft files, then the error as a compact banner directly above
| the composer row (where the eye already is), then the row itself. While
| a message is out Send becomes Stop, which drops the wait for the answer.
*/
export function Composer({ sending, stopping = false, error, files, onSend, onStop = null, onRetry, onRemoveFile, onAddFiles, onKeyDown, onPaste }) {

    return html`
        ${files.length > 0 && html`
            <ul class="chat-files chat-draft-files" aria-label="Files to send">
                ${files.map((file, index) => html`
                    <li class="chat-file">${file.name} <span>${bytes(file.size)}</span>
                        <button type="button" class="chat-file-remove" aria-label=${`Remove ${file.name}`}
                            onClick=${() => onRemoveFile(index)}>×</button>
                    </li>`)}
            </ul>`}

        ${error && html`
            <div class="chat-error" role="alert">
                <span class="chat-error-text">${error}</span>
                ${onRetry && html`<button type="button" class="chat-retry" onClick=${onRetry}>Retry</button>`}
            </div>`}

        <form class="chat-composer" onSubmit=${event => {
            event.preventDefault();
            const area = event.currentTarget.querySelector("textarea");
            onSend(area.value, area);
        }}>
            <button type="button" class="chat-tool attach" title="Attach images or text files" aria-label="Attach files"
                onClick=${event => event.currentTarget.parentElement?.querySelector(".chat-file-input")?.click()}></button>
            <input type="file" multiple hidden class="chat-file-input" tabindex="-1" aria-hidden="true"
                onChange=${event => { onAddFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
            <textarea class="chat-input" rows="1" placeholder="Message the model…" aria-label="Message"
                onInput=${autogrow}
                onKeyDown=${onKeyDown} onPaste=${onPaste}></textarea>
            ${sending && onStop
                ? html`<button type="button" class="chat-tool stop" title="Stop" aria-label="Stop answering"
                    disabled=${stopping} onClick=${onStop}></button>`
                : html`<button type="submit" class="chat-tool send" title="Send" aria-label="Send" disabled=${sending}></button>`}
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
