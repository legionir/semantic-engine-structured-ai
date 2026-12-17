"use strict";

/*
|--------------------------------------------------------------------------
| Direct chat
|--------------------------------------------------------------------------
|
| The home page's plain conversation with the model: text and attached
| files in, an answer out. No tools, no project, no workspace — the model
| cannot read or change anything on the server, so it is a chat, not a
| run. Each conversation is one JSON file in <dataHome>/chats/<id>.json.
|
| An image is sent to the model as an image (unless MODEL_IMAGE_INPUT is
| off); a text file is placed in the message as text. Attachments stay
| in the file so later turns still see them, and are left out of what the
| browser reads back, which needs only their names and sizes. Stop (HC-4)
| drops the wait for an answer and frees the chat.
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const AtomicFile = require("../persistence/AtomicFile");
const Settings = require("../config");
const { modelContent, answerText, unwrapEnvelope, failureText } = require("./DirectChatModel");

const ID_PATTERN = /^chat-[a-z0-9]{6,32}$/;
/* fixed by the chat format: characters per message, files per message, turns sent back */
const LIMITS = Object.freeze({ text: 100000, attachments: 8, history: 40 });
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const SYSTEM_PROMPT = [
    "You are a helpful, accurate assistant in a direct chat.",
    "You have no tools and no access to the user's files or projects beyond what they attach to a message.",
    "Answer in the language the user writes in. Use Markdown when it helps (lists, code blocks), and keep answers as short as the question allows."
].join(" ");

/* the chats waiting for an answer, each with the Stop that drops it (HC-4) */
const pending = new Map();

/*
| Review #11: every read-modify-write of one chat file runs under that
| chat's lock, so a pin set while send() waits for the model is never
| overwritten by send()'s older copy. send() holds the lock only around
| its two writes, not while the model answers.
*/
const locks = new Map();

async function withChatLock(id, fn) {

    const previous = locks.get(id) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    const tail = previous.then(() => current);

    locks.set(id, tail);

    try {
        await previous;
        return await fn();
    } finally {
        release();
        if (locks.get(id) === tail) locks.delete(id);
    }
}


function chatsDir(dataHome) {

    const home =
        dataHome ||
        require("../projects/ProjectStore").resolveDataHome();

    return path.join(home, "chats");
}


function fail(status, message) {

    return Object.assign(new Error(message), { status });
}


function fileFor(id, dataHome) {

    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
        throw fail(404, "unknown chat");
    }

    return path.join(chatsDir(dataHome), `${id}.json`);
}


async function read(id, dataHome) {

    try {
        return JSON.parse(await fs.promises.readFile(fileFor(id, dataHome), "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") throw fail(404, "unknown chat");
        throw error;
    }
}


async function write(chat, dataHome) {

    /* plan D1: unique temp name, writes to one chat queued in order */
    await AtomicFile.writeFileAsync(fileFor(chat.id, dataHome), JSON.stringify(chat));
}


/* what the browser reads: attachments by name and size only */
function view(chat) {

    return {
        id: chat.id,
        title: chat.title,
        created_at: chat.created_at,
        updated_at: chat.updated_at,
        pinned: chat.pinned === true,
        pending: pending.has(chat.id),
        messages: chat.messages.map(message => ({
            ...message,
            attachments: (message.attachments || []).map(({ name, type, size, kind }) => ({ name, type, size, kind }))
        }))
    };
}


/* the conversation sheet's one-line preview: the last real message */
function previewOf(chat) {

    const last = [...(chat.messages || [])].reverse().find(message => message.role !== "error");
    const text = String(last?.content || "").replace(/\s+/g, " ").trim();

    return text.length > 80 ? `${text.slice(0, 79)}\u2026` : text;
}


async function list(options = {}) {

    const dir = chatsDir(options.dataHome);
    let names;

    try {
        names = await fs.promises.readdir(dir);
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }

    const chats = [];

    for (const name of names) {

        if (!name.endsWith(".json")) continue;

        try {
            const chat = JSON.parse(await fs.promises.readFile(path.join(dir, name), "utf8"));
            chats.push({
                id: chat.id,
                title: chat.title,
                updated_at: chat.updated_at,
                pinned: chat.pinned === true,
                preview: previewOf(chat),
                messages: chat.messages.length
            });
        } catch (error) {
            /* a damaged file is skipped, not fatal */
            require("../runtime/LogStore").logs.warn("dashboard", `a damaged direct chat file was skipped: ${error && error.message}`); /* plan D9 */
        }
    }

    return chats.sort((a, b) =>
        a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : String(b.updated_at).localeCompare(String(a.updated_at)));
}


async function create(options = {}) {

    const now = new Date().toISOString();
    const chat = {
        id: `chat-${crypto.randomBytes(6).toString("hex")}`,
        title: "New chat",
        created_at: now,
        updated_at: now,
        messages: []
    };

    await write(chat, options.dataHome);
    await prune(options.dataHome, chat.id);

    return view(chat);
}


/* plan D3: at most DIRECT_CHAT_MAX chats; the least recently used go,
   never the one just created or one waiting for an answer */
async function prune(dataHome, keep) {

    const max = Number(Settings.get("DIRECT_CHAT_MAX")) || 0;
    if (max <= 0) return [];

    const chats = await list({ dataHome });
    const dropped = [];

    for (const chat of chats.slice(max).reverse()) {
        if (chat.id === keep || chat.pinned === true || pending.has(chat.id)) continue;
        await fs.promises.rm(fileFor(chat.id, dataHome), { force: true });
        dropped.push(chat.id);
    }

    return dropped;
}


async function get(id, options = {}) {

    return view(await read(id, options.dataHome));
}


/* one change to a chat's own fields, under its lock */
async function patch(id, change, options = {}) {

    return withChatLock(id, async () => {
        const chat = await read(id, options.dataHome);
        change(chat);
        await write(chat, options.dataHome);
        return view(chat);
    });
}


/* the conversation sheet's PINNED group: kept across sessions in the
   chat's own file, and prune() never drops a pinned chat */
const setPinned = (id, pinned, options) => patch(id, chat => { chat.pinned = pinned === true; }, options);


/* a long press in the sheet (F1-5); the name outlives send()'s title */
async function rename(id, title, options) {

    const name = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!name) throw fail(400, "title is required");

    return patch(id, chat => { chat.title = name; chat.renamed = true; }, options);
}


/*
| Writes send()'s copy of the chat under the lock, keeping what other
| writers changed in the meantime: the pin today, any field send() does not
| own. send() owns messages, title (unless renamed) and updated_at.
*/
async function writeOwnFields(chat, dataHome) {

    return withChatLock(chat.id, async () => {

        let latest = null;

        try {
            latest = await read(chat.id, dataHome);
        } catch (error) {
            if (error.status !== 404) throw error;
        }

        const merged = latest
            ? { ...latest, messages: chat.messages, title: latest.renamed ? latest.title : chat.title, updated_at: chat.updated_at }
            : chat;

        await write(merged, dataHome);

        return merged;
    });
}


async function remove(id, options = {}) {

    return withChatLock(id, async () => {
        if (pending.has(id)) throw fail(409, "the chat is waiting for an answer");
        try {
            await fs.promises.unlink(fileFor(id, options.dataHome));
        } catch (error) {
            if (error.code === "ENOENT") throw fail(404, "unknown chat");
            throw error;
        }
    });
}


/* {name, type, data: base64 or data: URL} → a stored attachment */
function attachment(raw, maxBytes) {

    if (!raw || typeof raw !== "object") throw fail(400, "an attachment must be an object");

    const name = String(raw.name || "file").replace(/[\r\n]/g, " ").slice(0, 120);
    const data = String(raw.data || "").replace(/^data:[^,]*;base64,/, "");
    const bytes = Buffer.from(data, "base64");

    if (bytes.length === 0) throw fail(400, `${name} is empty`);
    if (bytes.length > maxBytes) throw fail(413, `${name} is larger than ${Math.round(maxBytes / 1000)} KB`);

    const type = String(raw.type || "").toLowerCase();

    if (IMAGE_TYPES.includes(type)) {
        return { name, type, size: bytes.length, kind: "image", data: bytes.toString("base64") };
    }

    /* anything else must be text: UTF-8 without NUL bytes */
    const content = bytes.toString("utf8");

    if (content.includes("\u0000") || content.includes("\uFFFD")) {
        throw fail(415, `${name} is neither an image (PNG, JPEG, WebP, GIF) nor a text file`);
    }

    return { name, type: type || "text/plain", size: bytes.length, kind: "text", data: content };
}


/*
| Adds the user's message, asks the model and adds its answer. While the
| model is answering the chat is marked pending; a second message is
| refused until the first is answered.
*/
async function send(id, input, deps) {

    const { callAI, settings, endpointFor, dataHome } = deps;
    const content = typeof input.content === "string" ? input.content.trim() : "";
    const files = Array.isArray(input.attachments) ? input.attachments : [];
    /* the picker's choice: "Auto" sends no model and the endpoint
       profile resolves one; a Provider/Model ref routes to that provider */
    const chosen = typeof input.model === "string" ? input.model.trim() : "";

    if (chosen.length > 300) throw fail(400, "the model name is at most 300 characters");
    if (!content && files.length === 0) throw fail(400, "write a message or attach a file");
    if (content.length > LIMITS.text) throw fail(413, `a message is at most ${LIMITS.text} characters`);
    if (files.length > LIMITS.attachments) throw fail(400, `at most ${LIMITS.attachments} files per message`);
    if (typeof callAI !== "function") throw fail(503, "no model is configured");
    if (pending.has(id)) throw fail(409, "the chat is still waiting for an answer");

    const maxBytes = Number(settings?.get?.("CHAT_MAX_ATTACHMENT_BYTES")) || 5000000;
    const attachments = files.map(file => attachment(file, maxBytes));
    // Reserve the turn synchronously, before taking a snapshot of history.
    const stopper = new AbortController();
    pending.set(id, stopper);
    let chat;

    try {
        chat = await withChatLock(id, () => read(id, dataHome));
        const now = new Date().toISOString();
        chat.messages.push({
            id: `m-${crypto.randomBytes(4).toString("hex")}`,
            role: "user",
            content,
            attachments,
            at: now
        });

        if (chat.title === "New chat") {
            const first = content || attachments[0].name;
            chat.title = first.replace(/\s+/g, " ").slice(0, 60);
        }
        chat.updated_at = now;

        chat = await writeOwnFields(chat, dataHome);

        const imagesAllowed = settings?.get?.("MODEL_IMAGE_INPUT") !== "off";
        const history = chat.messages.filter(message => message.role !== "error").slice(-LIMITS.history);
        const agentDefinition = { name: "direct_chat", ...(chosen ? { model: chosen } : {}) };
        let model = null;

        try {
            /* the same definition the call gets: a chosen ref shows as its
               model part, an auto pick as whatever the profile resolves */
            model = typeof endpointFor === "function" ? endpointFor("MAIN", agentDefinition)?.model || null : null;
        } catch {
            model = null;
        }

        let reply;

        try {

            /* HC-4: Stop drops the wait; a late answer is discarded */
            const stoppedError = () => Object.assign(new Error("stopped"), { stopped: true });
            if (stopper.signal.aborted) throw stoppedError();
            const stopped = new Promise((resolve, reject) => stopper.signal.addEventListener("abort", () => reject(stoppedError()), { once: true }));
            const response = await Promise.race([stopped, callAI({
                messages: [
                    { role: "system", content: SYSTEM_PROMPT },
                    ...history.map(message => ({ role: message.role, content: modelContent(message, imagesAllowed) }))
                ],
                agentDefinition,
                tools: undefined,
                responseFormat: null,
                role: "MAIN",
                scope: "chat"
            })]);

            reply = {
                role: "assistant",
                content: answerText(response) || "(the model returned an empty answer)",
                model: response?.model || model
            };

        } catch (error) {

            reply = error && error.stopped
                ? { role: "error", content: "Stopped: the answer was not waited for.", stopped: true, model }
                : { role: "error", content: failureText(error, chosen), model };
        }

        chat.messages.push({ id: `m-${crypto.randomBytes(4).toString("hex")}`, ...reply, at: new Date().toISOString() });
        chat.updated_at = new Date().toISOString();

        chat = await writeOwnFields(chat, dataHome);

    } finally {
        pending.delete(id);
    }

    return view(chat);
}


/* HC-4: Stop the answer a chat is waiting for; false when it waits for none */
function stop(id) {

    const stopper = pending.get(id);

    if (!stopper) return false;

    stopper.abort();
    return true;
}


module.exports = {
    ID_PATTERN,
    chatsDir,
    list,
    create,
    get,
    setPinned,
    rename,
    remove,
    send,
    stop,
    unwrapEnvelope
};
