/*
|--------------------------------------------------------------------------
| Home page: direct chat
|--------------------------------------------------------------------------
|
| A plain conversation with the model: messages and attached files only.
| The model gets no tools, no project and no access to the server's
| files (agent/dashboard/DirectChat.js). Images go as images, text files
| as text; anything else is refused by the server with a clear message.
*/

import { render } from "../vendor/preact.module.js";
import { Markdown } from "../app/markdown.js";
import { directionOf, syncDirection } from "../app/direction.js";
import { api, html, bytes, storageGet, storageSet } from "./api.js";

const LAST_CHAT_KEY = "structured-ai.home.chat";
/* the model the composer's picker chose; "" (Auto) is the default */
const MODEL_KEY = "structured-ai.home.chat.model";
/* the server enforces CHAT_MAX_ATTACHMENT_BYTES; this only stops a huge read */
const LIMITS = Object.freeze({ fileBytes: 20 * 1024 * 1024 });

const state = {
    chats: [],
    chat: null,
    files: [],
    sending: false,
    error: "",
    loaded: false,
    model: storageGet(MODEL_KEY) || "",
    modelGroups: null
};

let container = null;


function draw() {

    if (container) render(html`<${Chat} />`, container);
}


function scrollToEnd() {

    requestAnimationFrame(() => {
        const list = container?.querySelector(".chat-messages");
        if (list) list.scrollTop = list.scrollHeight;
    });
}


async function refreshList() {

    const { chats } = await api("/api/chats");
    state.chats = chats;
}


/* the picker's groups: the default catalog and one per available
   provider; a failure leaves that group empty, never the whole list */
async function loadModels() {

    try {
        const { groups } = await api("/api/chats/models");
        state.modelGroups = Array.isArray(groups) ? groups : [];
    } catch {
        state.modelGroups = [];
    }
}


async function openChat(id) {

    state.error = "";

    try {
        const { chat } = await api(`/api/chats/${encodeURIComponent(id)}`);
        state.chat = chat;
        storageSet(LAST_CHAT_KEY, chat.id);
    } catch (error) {
        state.chat = null;
        storageSet(LAST_CHAT_KEY, null);
        if (error.status !== 404) state.error = error.message;
    }

    draw();
    scrollToEnd();
}


async function newChat() {

    state.error = "";

    /* an empty chat is reused instead of piling up empty ones */
    if (state.chat && state.chat.messages.length === 0) {
        container?.querySelector(".chat-input")?.focus();
        return;
    }

    try {
        const { chat } = await api("/api/chats", { method: "POST", body: {} });
        state.chat = chat;
        storageSet(LAST_CHAT_KEY, chat.id);
        await refreshList();
    } catch (error) {
        state.error = error.message;
    }

    draw();
    container?.querySelector(".chat-input")?.focus();
}


async function deleteChat() {

    if (!state.chat || !globalThis.confirm?.(`Delete the chat "${state.chat.title}"?`)) return;

    try {
        await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, { method: "DELETE" });
        state.chat = null;
        storageSet(LAST_CHAT_KEY, null);
        await refreshList();
        if (state.chats[0]) await openChat(state.chats[0].id);
    } catch (error) {
        state.error = error.message;
    }

    draw();
}


function readFile(file) {

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error(`could not read ${file.name}`));
        reader.readAsDataURL(file);
    });
}


async function addFiles(fileList) {

    state.error = "";

    for (const file of [...(fileList || [])]) {

        if (file.size > LIMITS.fileBytes) {
            state.error = `${file.name} is larger than ${bytes(LIMITS.fileBytes)}`;
            continue;
        }

        try {
            state.files.push({ name: file.name || "pasted image", type: file.type, size: file.size, data: await readFile(file) });
        } catch (error) {
            state.error = error.message;
        }
    }

    draw();
}


async function send(textarea) {

    const content = textarea.value.trim();

    if (state.sending || (!content && state.files.length === 0)) return;

    state.sending = true;
    state.error = "";

    const files = state.files;

    try {

        if (!state.chat) {
            const { chat } = await api("/api/chats", { method: "POST", body: {} });
            state.chat = chat;
            storageSet(LAST_CHAT_KEY, chat.id);
        }

        /* shown at once; the server's copy replaces it with the answer */
        state.chat = {
            ...state.chat,
            messages: [
                ...state.chat.messages,
                { id: "local", role: "user", content, attachments: files.map(({ name, type, size }) => ({ name, type, size })), at: new Date().toISOString() }
            ]
        };
        state.files = [];
        textarea.value = "";
        syncDirection(textarea);
        draw();
        scrollToEnd();

        const { chat } = await api(`/api/chats/${encodeURIComponent(state.chat.id)}/messages`, {
            method: "POST",
            body: {
                content,
                attachments: files.map(({ name, type, data }) => ({ name, type, data })),
                ...(state.model ? { model: state.model } : {})
            }
        });

        state.chat = chat;
        await refreshList();

    } catch (error) {

        state.error = error.message;

        /* the message did not go: give it back to the box */
        if (state.chat) {
            state.chat = { ...state.chat, messages: state.chat.messages.filter(message => message.id !== "local") };
        }
        textarea.value = content;
        syncDirection(textarea);
        state.files = files;
    } finally {
        state.sending = false;
    }

    draw();
    scrollToEnd();
}


function onKeyDown(event) {

    /* Enter sends on a keyboard; on a touch screen it is a new line */
    const coarse = globalThis.matchMedia?.("(pointer: coarse)")?.matches;

    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !coarse) {
        event.preventDefault();
        send(event.currentTarget);
    }
}


function onPaste(event) {

    const files = [...(event.clipboardData?.files || [])];

    if (files.length > 0) {
        event.preventDefault();
        addFiles(files);
    }
}


/* "14:05" today, "Nov 28" before */
function when(at) {

    const date = new Date(at);

    if (Number.isNaN(date.getTime())) return "";

    return date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString("en", { month: "short", day: "numeric" });
}


function Message({ message }) {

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


function modelValue(group, name) {

    return group.prefix ? `${group.prefix}/${name}` : name;
}


function ModelPicker() {

    const groups = (state.modelGroups || []).filter(group => (group.models || []).length > 0);
    /* a saved choice whose provider disappeared stays selectable */
    const known = new Set(groups.flatMap(group => group.models.map(name => modelValue(group, name))));
    const stray = state.model && !known.has(state.model) ? [state.model] : [];

    return html`
        <select class="chat-model" aria-label="Model" title="Model for this chat"
            value=${state.model}
            onChange=${event => {
                state.model = event.currentTarget.value;
                storageSet(MODEL_KEY, state.model || null);
            }}>
            <option value="">Auto</option>
            ${stray.map(name => html`<option value=${name}>${name}</option>`)}
            ${groups.map(group => html`
                <optgroup key=${group.name} label=${group.name}>
                    ${group.models.map(name => html`<option value=${modelValue(group, name)}>${name}</option>`)}
                </optgroup>`)}
        </select>`;
}


function Chat() {

    const chat = state.chat;
    const messages = chat ? chat.messages : [];

    return html`
        <aside class="chat-sidebar" aria-label="Chats">
            <button type="button" class="chat-new" onClick=${newChat}>New chat</button>
            <ul class="chat-list">
                ${state.chats.map(item => html`
                    <li key=${item.id}>
                        <button type="button" class=${`chat-list-item${chat && chat.id === item.id ? " active" : ""}`}
                            aria-current=${chat && chat.id === item.id ? "true" : undefined}
                            onClick=${() => openChat(item.id)}>
                            <span class="chat-list-title" dir=${directionOf(item.title)}>${item.title}</span>
                            <span class="chat-list-meta">${when(item.updated_at)}</span>
                        </button>
                    </li>`)}
            </ul>
            ${state.loaded && state.chats.length === 0 && html`<p class="home-muted">No chats yet.</p>`}
        </aside>

        <div class="chat-main">
        <header class="chat-head">
            <h2 class="chat-title" dir=${chat ? directionOf(chat.title) : "ltr"}>${chat ? chat.title : "New direct chat"}</h2>
            <select class="chat-picker" aria-label="Conversation"
                onChange=${event => event.currentTarget.value && openChat(event.currentTarget.value)}>
                ${!chat && html`<option value="" selected>New chat</option>`}
                ${chat && !state.chats.some(item => item.id === chat.id) && html`<option value=${chat.id} selected>${chat.title}</option>`}
                ${state.chats.map(item => html`<option value=${item.id} selected=${Boolean(chat && item.id === chat.id)}>${item.title}</option>`)}
            </select>
            <button type="button" class="chat-tool new" title="New chat" aria-label="New chat" onClick=${newChat}></button>
            <button type="button" class="chat-tool delete" title="Delete this chat" aria-label="Delete this chat"
                disabled=${!chat || state.sending} onClick=${deleteChat}></button>
        </header>

        <div class="chat-messages" role="log" aria-live="polite">
            ${messages.length === 0 && html`
                <div class="chat-empty">
                    <p><strong>Ask anything.</strong></p>
                    <p>A direct chat with the model: no tools, no project and no access to the server's files. Attach images or text files to talk about them.</p>
                </div>`}
            ${messages.map(message => html`<${Message} key=${message.id} message=${message} />`)}
            ${state.sending && html`<div class="chat-message assistant"><div class="bubble pending">Thinking…</div></div>`}
        </div>

        ${state.error && html`<p class="chat-error" role="alert">${state.error}</p>`}

        ${state.files.length > 0 && html`
            <ul class="chat-files chat-draft-files" aria-label="Files to send">
                ${state.files.map((file, index) => html`
                    <li class="chat-file">${file.name} <span>${bytes(file.size)}</span>
                        <button type="button" class="chat-file-remove" aria-label=${`Remove ${file.name}`}
                            onClick=${() => { state.files.splice(index, 1); draw(); }}>×</button>
                    </li>`)}
            </ul>`}

        <form class="chat-composer" onSubmit=${event => { event.preventDefault(); send(event.currentTarget.querySelector("textarea")); }}>
            <textarea class="chat-input" rows="2" placeholder="Message the model…" aria-label="Message"
                onInput=${event => syncDirection(event.currentTarget)} onKeyDown=${onKeyDown} onPaste=${onPaste}></textarea>
            <${ModelPicker} />
            <label class="chat-tool attach" title="Attach images or text files">
                <span class="visually-hidden">Attach files</span>
                <input type="file" multiple hidden onChange=${event => { addFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
            </label>
            <button type="submit" class="chat-tool send" title="Send" aria-label="Send" disabled=${state.sending}></button>
        </form>
        </div>`;
}


export async function mountChat(element) {

    container = element;
    draw();

    element.addEventListener("dragover", event => {
        if ([...(event.dataTransfer?.types || [])].includes("Files")) event.preventDefault();
    });
    element.addEventListener("drop", event => {
        if (event.dataTransfer?.files?.length) {
            event.preventDefault();
            addFiles(event.dataTransfer.files);
        }
    });

    try {
        await Promise.all([refreshList(), loadModels()]);
        const last = storageGet(LAST_CHAT_KEY);
        const target = state.chats.find(item => item.id === last) || state.chats[0];
        if (target) await openChat(target.id);
    } catch (error) {
        state.error = error.status === 403
            ? "The direct chat needs a token that may write to every project."
            : error.message;
    }

    state.loaded = true;
    draw();
}
