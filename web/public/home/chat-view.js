/*
|--------------------------------------------------------------------------
| Home chat: message view (UI-1.3)
|--------------------------------------------------------------------------
|
| How one message and the whole message log are drawn. Kept apart from
| the controller so the composer and the conversation sheet can change
| without touching the rendering of history.
|--------------------------------------------------------------------------
*/

import { Markdown } from "../app/markdown.js";
import { directionOf } from "../app/direction.js";
import { html, bytes } from "./api.js";


/* "14:05" today, "Nov 28" before */
export function when(at) {

    const date = new Date(at);

    if (Number.isNaN(date.getTime())) return "";

    return date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString("en", { month: "short", day: "numeric" });
}


export function Message({ message }) {

    const dir = directionOf(message.content);
    const attachments = message.attachments || [];

    return html`
        <div class=${`chat-message ${message.role}`}>
            <div class=${`bubble ${message.role} ${dir}`} dir=${dir}>
                ${message.role === "assistant"
                    ? html`<${Markdown} text=${message.content} />`
                    : html`<div class="message-content">${message.content}</div>`}
                ${attachments.length > 0 && html`
                    <ul class="chat-files">
                        ${attachments.map(file => html`<li class="chat-file" title=${file.type}>${file.name} <span>${bytes(file.size)}</span></li>`)}
                    </ul>`}
            </div>
            ${message.role !== "user" && message.model && html`<p class="chat-meta">${message.model}</p>`}
        </div>`;
}


/*
| The log is a polite live region that only announces what is added (a new
| message), never the whole history again: Preact keeps the keyed message
| nodes in place, and chat.js remounts the log per conversation (key) so
| opening a chat does not read every old message out. `onScroll` lets the
| controller know whether the reader is still at the bottom.
*/
export function MessageLog({ messages, sending, empty, onScroll }) {

    return html`
        <div class="chat-messages" role="log" aria-live="polite" aria-relevant="additions"
            onScroll=${onScroll}>
            ${messages.length === 0 && empty}
            ${messages.map(message => html`<${Message} key=${message.id} message=${message} />`)}
            ${sending && html`<div class="chat-message assistant"><div class="bubble pending">Thinking…</div></div>`}
        </div>`;
}
