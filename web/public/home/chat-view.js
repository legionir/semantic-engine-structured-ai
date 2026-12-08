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

    const attachments = message.attachments || [];

    return html`
        <div class=${`chat-message ${message.role}`}>
            <div class=${`bubble ${message.role}`}>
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
            ${sending && html`<${Typing} />`}
        </div>`;
}


/* HC-4: three dots while the model answers, announced once as a status */
export function Typing() {

    return html`
        <div class="chat-message assistant chat-typing" role="status" aria-label="The model is answering">
            <div class="bubble typing" aria-hidden="true"><span></span><span></span><span></span></div>
        </div>`;
}


/* the wide-screen list of chats beside the conversation */
export function ChatSidebar({ chats, current, loaded, onNew, onOpen }) {

    return html`
        <aside class="chat-sidebar" aria-label="Chats">
            <button type="button" class="chat-new" onClick=${onNew}>New chat</button>
            <ul class="chat-list">
                ${chats.map(item => html`
                    <li key=${item.id}>
                        <button type="button" class=${`chat-list-item${current === item.id ? " active" : ""}`}
                            aria-current=${current === item.id ? "true" : undefined}
                            onClick=${() => onOpen(item.id)}>
                            <span class="chat-list-title">${item.title}</span>
                            <span class="chat-list-meta">${when(item.updated_at)}</span>
                        </button>
                    </li>`)}
            </ul>
            ${loaded && chats.length === 0 && html`<p class="home-muted">No chats yet.</p>`}
        </aside>`;
}
