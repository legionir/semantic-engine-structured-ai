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
import { api, html, storageGet, storageSet } from "./api.js";
import { MessageLog, ChatSidebar } from "./chat-view.js";
import { Composer, hugViewport } from "./chat-composer.js";
import { checkModelChoice, fetchModelGroups } from "./chat-models.js";
import { openConversationSheet, openChatMenuSheet } from "./chat-sheet.js";
import { openModelSheet, shortModel } from "./chat-model-sheet.js";
import { readFiles } from "./chat-files.js";
import { createFollower } from "./chat-follow.js";
import { createChatActions } from "./chat-manage.js";
import { isDeletePending } from "../ui/conversation-sheet.js";

const LAST_CHAT_KEY = "structured-ai.home.chat";
/* the model the composer's picker chose; "" (Auto) is the default */
const MODEL_KEY = "structured-ai.home.chat.model";
/* the server enforces CHAT_MAX_ATTACHMENT_BYTES; this only stops a huge read */
const SUGGESTIONS = [
    "Summarize this in three bullets",
    "Explain this error and how to fix it",
    "Draft a short reply"
];

const state = {
    chats: [],
    chat: null,
    files: [],
    opening: false,
    error: "",
    loaded: false,
    failed: null,
    model: storageGet(MODEL_KEY) || "",
    modelGroups: null,
    modelsError: null
};

let container = null;
let disposeViewport = null;
let chatNavigation = 0;
let chatListRequest = 0;
let modelRequest = 0;
let modelOpening = 0;
let modelSheet = null;
const activeSends = new Map();
const drafts = new Map();
const temporaryChat = Symbol("new chat");
const keyOf = () => state.chat?.id || temporaryChat;

function selectedSend() { return activeSends.get(keyOf()) || null; }
function textBox() { return container?.querySelector(".chat-input"); }

function rememberDraft() {
    drafts.set(keyOf(), { text: textBox()?.value || "", files: state.files, error: state.error, failed: state.failed });
}

function restoreDraft() {
    const draft = drafts.get(keyOf());
    state.files = draft?.files || [];
    state.error = draft?.error || "";
    state.failed = draft?.failed || null;
    draw();
    const box = textBox();
    if (box) box.value = draft?.text || "";
}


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

    const request = ++chatListRequest;
    const { chats } = await api("/api/chats");
    if (request !== chatListRequest) return;
    /* a chat whose delete waits on its Undo stays out of the lists */
    state.chats = (Array.isArray(chats) ? chats : []).filter(chat => !isDeletePending(chat.id));
}


/* the picker's groups: one per provider (there is no "default" group);
   a failure leaves that group empty with its error, never the whole
   list. `refresh` asks the server to fetch the lists again now. */
async function loadModels({ refresh = false } = {}) {

    const request = ++modelRequest;
    const { groups, error } = await fetchModelGroups(api, { refresh });
    if (request !== modelRequest) return false;
    state.modelsError = error;
    state.modelGroups = groups || state.modelGroups || [];
    if (error) return true;

    /* a choice saved bare by the old "default" group gets its provider prefix back (chat-models.js) */
    const check = state.model ? checkModelChoice(state.model, state.modelGroups) : null;
    if (check && check.status === "migrated") { state.model = check.value; storageSet(MODEL_KEY, check.value); }
    return true;
}


async function openChat(id) {

    if (state.chat?.id === id && !state.opening) return;
    const navigation = ++chatNavigation;
    state.opening = true;
    draw();
    try {
        const { chat } = await api(`/api/chats/${encodeURIComponent(id)}`);
        if (navigation !== chatNavigation || chat?.id !== id) return;
        if (keyOf() !== id) rememberDraft();
        state.chat = activeSends.get(id)?.visibleChat || chat;
        storageSet(LAST_CHAT_KEY, chat.id);
        restoreDraft();
        scrollToEnd({ force: true });
    } catch (error) {
        if (navigation === chatNavigation && error.status !== 404) state.error = error.message;
    } finally {
        if (navigation === chatNavigation) { state.opening = false; draw(); }
    }
}


async function newChat() {

    if (state.chat && state.chat.messages.length === 0 && !state.opening) {
        textBox()?.focus();
        return;
    }
    const navigation = ++chatNavigation;
    state.opening = true;
    draw();
    try {
        const { chat } = await api("/api/chats", { method: "POST", body: {} });
        if (navigation !== chatNavigation) return;
        rememberDraft();
        state.chat = chat;
        storageSet(LAST_CHAT_KEY, chat.id);
        restoreDraft();
        void refreshList().then(draw).catch(() => {});
    } catch (error) {
        if (navigation === chatNavigation) state.error = error.message;
    } finally {
        if (navigation === chatNavigation) { state.opening = false; draw(); textBox()?.focus(); }
    }
}

const { deleteChat, togglePin, renameChat } = createChatActions({
    state, api, refreshList, openChat, draw: () => draw(),
    forget: () => storageSet(LAST_CHAT_KEY, null)
});


async function addFiles(fileList) {

    const key = keyOf();
    const { files, error } = await readFiles(fileList);
    if (keyOf() !== key) {
        const draft = drafts.get(key) || { text: "", files: [], failed: null };
        drafts.set(key, { ...draft, files: [...draft.files, ...files], error });
        return;
    }
    state.files = [...state.files, ...files];
    state.error = error;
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


/* Each conversation owns its in-flight send, stop request, and failed draft. */
async function doSend(content, files, textarea = null) {

    content = (content || "").trim();
    if (state.opening || selectedSend() || (!content && files.length === 0)) return;
    let key = keyOf();
    let chat = state.chat;
    const model = state.model;
    const operation = { stopping: false, visibleChat: chat };
    activeSends.set(key, operation);
    state.error = "";
    state.failed = null;
    state.files = state.files.filter(file => !files.includes(file));
    if (textarea && textarea.value.trim() === content) {
        textarea.value = "";
        textarea.style.height = "";
    }
    draw();

    try {
        if (!chat) {
            ({ chat } = await api("/api/chats", { method: "POST", body: {} }));
            const visible = keyOf() === key && !state.opening;
            if (!visible && drafts.has(key)) { drafts.set(chat.id, drafts.get(key)); drafts.delete(key); }
            activeSends.delete(key);
            key = chat.id;
            activeSends.set(key, operation);
            if (visible) {
                state.chat = chat;
                storageSet(LAST_CHAT_KEY, chat.id);
            }
        }
        operation.visibleChat = {
            ...chat,
            messages: [...chat.messages, { id: "local", role: "user", content,
                attachments: files.map(({ name, type, size }) => ({ name, type, size })), at: new Date().toISOString() }]
        };
        if (keyOf() === key) {
            state.chat = operation.visibleChat;
            draw();
            scrollToEnd({ force: true });
        }
        const { chat: saved } = await api(`/api/chats/${encodeURIComponent(key)}/messages`, {
            method: "POST",
            body: { content, attachments: files.map(({ name, type, data }) => ({ name, type, data })), ...(model ? { model } : {}) }
        });
        if (saved?.id !== key) throw new Error("The server did not return the selected conversation.");
        if (keyOf() === key) state.chat = saved;
    } catch (error) {
        const failed = { key, content, files };
        if (keyOf() === key) {
            state.error = error.message;
            state.failed = failed;
            if (state.chat) state.chat = { ...state.chat, messages: state.chat.messages.filter(message => message.id !== "local") };
            if (!textBox()?.value) {
                state.files = [...files, ...state.files];
                if (textBox()) textBox().value = content;
            }
        } else {
            const draft = drafts.get(key) || { text: "", files: [] };
            drafts.set(key, { text: draft.text || content, files: draft.text ? draft.files : [...files, ...draft.files], failed, error: error.message });
        }
    } finally {
        activeSends.delete(key);
        draw();
        if (keyOf() === key) scrollToEnd();
        void refreshList().then(draw).catch(() => {});
    }
}


async function stopSend() {

    const id = state.chat?.id;
    const operation = id && activeSends.get(id);
    if (!operation || operation.stopping) return;
    operation.stopping = true;
    draw();
    try {
        await api(`/api/chats/${encodeURIComponent(id)}/stop`, { method: "POST", body: {} });
    } catch (error) {
        if (activeSends.get(id) !== operation) return;
        operation.stopping = false;
        if (keyOf() === id) { state.error = error.message; draw(); }
    }
}


async function sendFromComposer(content, textarea) {
    await doSend(content, state.files, textarea);
}


function retry() {
    const failed = state.failed;
    if (failed?.key !== keyOf()) return;
    void doSend(failed.content, failed.files, textBox());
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
        onDelete: deleteChat,
        onRename: renameChat,
        trigger: event.currentTarget
    });
}


async function openModels(event) {

    const trigger = event.currentTarget;
    const host = container;
    const opening = ++modelOpening;
    if (modelSheet?.isOpen) return;
    const latest = await loadModels();
    if (!latest || opening !== modelOpening || host !== container || !trigger.isConnected) return;
    draw();
    modelSheet = openModelSheet({
        model: state.model,
        groups: state.modelsError ? null : state.modelGroups,
        error: state.modelsError,
        onPick: setModel,
        onRefresh: () => setModel(REFRESH_MODELS),
        trigger
    });
}

function openMenu(event) {

    openChatMenuSheet({
        chat: state.chat,
        onNew: newChat,
        onPin: togglePin,
        onDelete: () => deleteChat(),
        trigger: event.currentTarget
    });
}


function Chat() {

    const chat = state.chat;
    const sending = selectedSend();
    const messages = chat ? chat.messages : [];

    return html`
        <${ChatSidebar} chats=${state.chats} current=${chat ? chat.id : null} loaded=${state.loaded}
            onNew=${newChat} onOpen=${openChat} />

        <div class="chat-main">
        <header class="chat-head">
            <button type="button" class="chat-picker-button" aria-haspopup="dialog"
                aria-label="Conversations" title="Conversations"
                onClick=${openConversations}>
                <span class="chat-picker-main">
                    <span class="chat-picker-title">${chat ? chat.title : "New chat"}</span>
                    <span class="chat-picker-subtitle">direct chat</span>
                </span>
                <span class="chat-picker-caret" aria-hidden="true">▾</span>
            </button>
            <button type="button" class="chat-model-chip" aria-haspopup="dialog"
                aria-label=${`Model: ${state.model || "Auto"}`} title=${state.model || "Auto"}
                onClick=${openModels}>${shortModel(state.model)}</button>
            <button type="button" class="chat-tool menu" title="Chat menu" aria-label="Chat menu" aria-haspopup="dialog"
                onClick=${openMenu}></button>
        </header>

        <${MessageLog} key=${chat ? chat.id : "none"} messages=${messages} sending=${Boolean(sending)} onScroll=${follow.onScroll} empty=${html`
            <div class="chat-empty">
                <p><strong>Ask anything.</strong></p>
                <p>No tools, no project, no server files. Attach images or text files to talk about them.</p>
                ${!sending && html`<div class="chat-suggestions" role="group" aria-label="Starter prompts">
                    ${SUGGESTIONS.map(text => html`<button type="button" key=${text} class="s-chip" onClick=${() => sendFromComposer(text)}>${text}</button>`)}
                </div>`}
            </div>`} />

        ${!view.atBottom && messages.length > 0 && html`
            <div class="chat-jump-anchor">
                <button type="button" class=${`chat-jump${view.unseen ? " has-new" : ""}`}
                    aria-label=${view.unseen ? "Jump to latest: new messages" : "Jump to latest"}
                    onClick=${follow.jump}>Jump to latest</button>
            </div>`}

        <${Composer}
            sending=${Boolean(sending)}
            stopping=${Boolean(sending?.stopping)}
            error=${state.error}
            files=${state.files}
            onSend=${sendFromComposer}
            onStop=${stopSend}
            onRetry=${state.failed ? retry : null}
            onDismiss=${dismissError}
            onRemoveFile=${removeFile}
            onAddFiles=${addFiles}
            onKeyDown=${onKeyDown}
            onPaste=${onPaste} />
        </div>`;
}


/* × on the error banner: the error is hidden; a failed send keeps its text in the box */
function dismissError() {

    state.error = "";
    draw();
}


/* the keyboard listeners are released with the chat (and on a remount) */
export function unmountChat() {

    if (disposeViewport) disposeViewport();
    disposeViewport = null;
    if (container) render(null, container);
    container = null;
    modelOpening++;
    modelSheet?.close();
    modelSheet = null;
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
        if (target && !state.chat && !state.opening) await openChat(target.id);
    } catch (error) {
        state.error = error.status === 403
            ? "The direct chat needs a token that may write to every project."
            : error.message;
    }

    state.loaded = true;
    draw();
}
