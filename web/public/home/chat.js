/*
|--------------------------------------------------------------------------
| Home page: direct chat
|--------------------------------------------------------------------------
|
| A plain conversation with the model: messages and attached files only.
| The model gets no tools, no project and no access to the server's
| files (agent/dashboard/DirectChat.js). Images go as images, text files
| as text; anything else is refused by the server with a clear message.
|
| UI-1.3 splits the old monolith: chat-view.js draws the messages,
| chat-composer.js owns the floating composer, chat-sheet.js replaces the
| conversation <select>. Sending is optimistic; a failed send keeps the
| text and offers Retry. The log follows the newest message only while the
| reader is at its bottom; scrolled up, a "Jump to latest" button appears.
|--------------------------------------------------------------------------
*/

import { render } from "../vendor/preact.module.js";
import { directionOf, syncDirection } from "../app/direction.js";
import { api, html, storageGet, storageSet } from "./api.js";
import { MessageLog, when } from "./chat-view.js";
import { Composer, hugViewport } from "./chat-composer.js";
import { checkModelChoice } from "./chat-models.js";
import { openConversationSheet, openChatMenuSheet } from "./chat-sheet.js";
import { createFollower } from "./chat-follow.js";

const LAST_CHAT_KEY = "structured-ai.home.chat";
/* the model the composer's picker chose; "" (Auto) is the default */
const MODEL_KEY = "structured-ai.home.chat.model";
/* the server enforces CHAT_MAX_ATTACHMENT_BYTES; this only stops a huge read */
const LIMITS = Object.freeze({ fileBytes: 20 * 1024 * 1024 });

const SUGGESTIONS = [
    "Summarize this in three bullets",
    "Explain this error and how to fix it",
    "Draft a short reply"
];

const state = {
    chats: [],
    chat: null,
    files: [],
    sending: false,
    error: "",
    loaded: false,
    failed: null,
    model: storageGet(MODEL_KEY) || "",
    modelGroups: null
};

let container = null;
let disposeViewport = null;


function draw() {

    if (container) render(html`<${Chat} />`, container);
}


/* the log follows its newest message only while the reader is at the bottom */
const follow = createFollower({
    list: () => container?.querySelector(".chat-messages") || null,
    redraw: () => draw()
});
const view = follow.view;
const scrollToEnd = options => follow.toEnd(options);


async function refreshList() {

    const { chats } = await api("/api/chats");
    state.chats = Array.isArray(chats) ? chats : [];
}


/* the picker's groups: one per provider (there is no "default" group);
   a failure leaves that group empty with its error, never the whole
   list. `refresh` asks the server to fetch the lists again now. */
async function loadModels({ refresh = false } = {}) {

    try {
        const { groups } = await api(`/api/chats/models${refresh ? "?refresh=1" : ""}`);
        state.modelGroups = Array.isArray(groups) ? groups : [];
    } catch {
        state.modelGroups = state.modelGroups || [];
        return;
    }

    /* a choice saved bare by the old "default" group gets its provider prefix back (chat-models.js) */
    const check = state.model ? checkModelChoice(state.model, state.modelGroups) : null;
    if (check && check.status === "migrated") { state.model = check.value; storageSet(MODEL_KEY, check.value); }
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
    scrollToEnd({ force: true });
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

    if (!state.chat) return;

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


/* the conversation sheet's PINNED group; the server keeps the flag in
   the chat's own file and never prunes a pinned chat */
async function togglePin() {

    if (!state.chat) return;

    try {
        const { chat } = await api(`/api/chats/${encodeURIComponent(state.chat.id)}/pin`, {
            method: "PUT",
            body: { pinned: !(state.chat.pinned === true) }
        });
        state.chat = chat;
        await refreshList();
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
            state.error = `${file.name} is larger than ${LIMITS.fileBytes / 1024 / 1024} MB`;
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


function removeFile(index) {

    state.files.splice(index, 1);
    draw();
}


export const REFRESH_MODELS = "__refresh_models__";


function setModel(value) {

    /* the picker's "Refresh model list" entry: reload, keep the choice */
    if (value === REFRESH_MODELS) {
        draw();
        void loadModels({ refresh: true }).then(draw);
        return;
    }

    state.model = value;
    storageSet(MODEL_KEY, value || null);
    draw();
}


async function ensureChat() {

    if (state.chat) return;

    const { chat } = await api("/api/chats", { method: "POST", body: {} });
    state.chat = chat;
    storageSet(LAST_CHAT_KEY, chat.id);
}


/*
| Optimistic send: the message appears at once and the server's reply
| replaces the view. A failed send gives the text and the files back and
| keeps them in `state.failed` so the Retry button can try again.
*/
async function doSend(content, files, textarea = null) {

    content = (content || "").trim();

    if (state.sending || (!content && files.length === 0)) return;

    state.sending = true;
    state.error = "";
    state.failed = null;

    try {

        await ensureChat();

        /* shown at once; the server's copy replaces it with the answer */
        state.chat = {
            ...state.chat,
            messages: [
                ...state.chat.messages,
                { id: "local", role: "user", content, attachments: files.map(({ name, type, size }) => ({ name, type, size })), at: new Date().toISOString() }
            ]
        };
        state.files = [];
        if (textarea) {
            textarea.value = "";
            textarea.style.height = "";
            syncDirection(textarea);
        }
        draw();
        /* the reader's own message: always shown */
        scrollToEnd({ force: true });

        const chatId = state.chat.id;
        const { chat } = await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
            method: "POST",
            body: {
                content,
                attachments: files.map(({ name, type, data }) => ({ name, type, data })),
                ...(state.model ? { model: state.model } : {})
            }
        });

        /* the user may have switched chat while this was in flight */
        if (state.chat?.id === chatId) state.chat = chat;
        await refreshList();

    } catch (error) {

        state.error = error.message;
        state.failed = { content, files };

        /* the message did not go: give it back to the box */
        if (state.chat) {
            state.chat = { ...state.chat, messages: state.chat.messages.filter(message => message.id !== "local") };
        }
        state.files = files;
        if (textarea) {
            textarea.value = content;
            syncDirection(textarea);
        }
    } finally {
        state.sending = false;
    }

    draw();
    scrollToEnd();
}


async function sendFromComposer(content, textarea) {

    const files = state.files;
    await doSend(content, files, textarea);
}


function retry() {

    if (!state.failed) return;

    const { content, files } = state.failed;
    const box = container?.querySelector(".chat-input") || null;
    state.files = files;
    state.failed = null;
    /* the box holds the failed text: a successful retry clears it, but
       words typed since then are the reader's next message and stay */
    doSend(content, files, box && box.value.trim() === content ? box : null);
}


function onKeyDown(event) {

    /* Enter sends on a keyboard; on a touch screen it is a new line */
    const coarse = globalThis.matchMedia?.("(pointer: coarse)")?.matches;

    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !coarse) {
        event.preventDefault();
        sendFromComposer(event.currentTarget.value, event.currentTarget);
    }
}


function onPaste(event) {

    const files = [...(event.clipboardData?.files || [])];

    if (files.length > 0) {
        event.preventDefault();
        addFiles(files);
    }
}


function openConversations(event) {

    openConversationSheet({
        chats: state.chats,
        current: state.chat?.id || null,
        onPick: openChat,
        onNew: newChat,
        trigger: event.currentTarget
    });
}


function openMenu(event) {

    openChatMenuSheet({
        chat: state.chat,
        onNew: newChat,
        onPin: togglePin,
        onDelete: deleteChat,
        trigger: event.currentTarget
    });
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
            <button type="button" class="chat-picker-button" aria-haspopup="dialog"
                aria-label="Conversations" title="Conversations"
                onClick=${openConversations}>
                <span class="chat-picker-main">
                    <span class="chat-picker-title" dir=${chat ? directionOf(chat.title) : "ltr"}>${chat ? chat.title : "New chat"}</span>
                    <span class="chat-picker-subtitle">${state.model || "Auto"} · direct chat</span>
                </span>
                <span class="chat-picker-caret" aria-hidden="true">▾</span>
            </button>
            <button type="button" class="chat-tool menu" title="Chat menu" aria-label="Chat menu" aria-haspopup="dialog"
                onClick=${openMenu}></button>
        </header>

        <${MessageLog} key=${chat ? chat.id : "none"} messages=${messages} sending=${state.sending} onScroll=${follow.onScroll} empty=${html`
            <div class="chat-empty">
                <p><strong>Ask anything.</strong></p>
                <p>A direct chat with the model: no tools, no project and no access to the server's files. Attach images or text files to talk about them.</p>
            </div>`} />

        ${!view.atBottom && messages.length > 0 && html`
            <div class="chat-jump-anchor">
                <button type="button" class=${`chat-jump${view.unseen ? " has-new" : ""}`}
                    aria-label=${view.unseen ? "Jump to latest: new messages" : "Jump to latest"}
                    onClick=${follow.jump}>Jump to latest</button>
            </div>`}

        <${Composer}
            sending=${state.sending}
            error=${state.error}
            files=${state.files}
            model=${state.model}
            modelGroups=${state.modelGroups}
            suggestions=${messages.length === 0 && !state.sending ? SUGGESTIONS : []}
            onSend=${sendFromComposer}
            onRetry=${state.failed ? retry : null}
            onRemoveFile=${removeFile}
            onModelChange=${setModel}
            onAddFiles=${addFiles}
            onKeyDown=${onKeyDown}
            onPaste=${onPaste} />
        </div>`;
}


/* the keyboard listeners are released with the chat (and on a remount) */
export function unmountChat() {

    if (disposeViewport) disposeViewport();
    disposeViewport = null;
    if (container) render(null, container);
    container = null;
}


export async function mountChat(element) {

    if (disposeViewport) disposeViewport();
    container = element;
    /* the keyboard opening shrinks the list: keep its end in view */
    disposeViewport = hugViewport(element, () => { if (view.atBottom) scrollToEnd(); });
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
