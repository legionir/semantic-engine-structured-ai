import { apiFetch } from "../app/auth-transport.js";
import { projectStorage } from "./project-storage.js";

const SDK_VERSION = 1;
const MAX_NOTE_BYTES = 16 * 1024;
const APP_CARD_STATES = new Set(["disabled", "service-unavailable", "access-required"]);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const nonempty = value => typeof value === "string" && value.length > 0;

function isCard(value) {
    if (!value || !nonempty(value.id) || !nonempty(value.name) || !nonempty(value.version)) return false;
    const widget = value.kind === "widget";
    if (widget ? !nonempty(value.section) : value.kind !== undefined || value.section !== undefined) return false;
    if (value.status === "installed") return nonempty(value.body);
    return value.body === null && (widget ? value.status === "disabled" : APP_CARD_STATES.has(value.status));
}

function projectCard(value) {
    const { id, name, version, body, status, kind, section } = value;
    const base = { id, name, version, body, status };
    return kind === "widget" ? { ...base, kind, section } : base;
}

function isNote(value) {
    return value?.schemaVersion === SDK_VERSION && natural(value.revision) && value.revision < Number.MAX_SAFE_INTEGER &&
        typeof value.text === "string" && new TextEncoder().encode(value.text).byteLength <= MAX_NOTE_BYTES &&
        (value.updatedAt === null || natural(value.updatedAt));
}

async function cards(offset = 0, term = "", cancel) {
    const query = new URLSearchParams({ offset: String(offset), limit: "50" });
    if (term) query.set("q", term);
    const timeout = AbortSignal.timeout(8000);
    const response = await apiFetch(`/api/agent-os/v1/cards?${query}`, {
        cache: "no-store", credentials: "same-origin", signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout
    });
    if (response.status === 403 || response.status === 404) {
        return { schemaVersion: SDK_VERSION, cards: [], nextOffset: null, notesEnabled: false, catalogAvailable: false };
    }
    if (!response.ok) throw new Error("Agent OS cards unavailable");
    const payload = await response.json();
    if (payload?.schemaVersion !== SDK_VERSION || !Array.isArray(payload.cards) || payload.cards.length > 50 ||
        !payload.cards.every(isCard) || typeof payload.notesEnabled !== "boolean" ||
        (payload.nextOffset !== null && (!natural(payload.nextOffset) || payload.nextOffset <= offset || !payload.cards.length))) {
        throw new Error("Unsupported Agent OS cards contract");
    }
    // Only the browser adapter may mark an unavailable page; ignore unused envelope fields.
    const { schemaVersion, cards: rows, nextOffset, notesEnabled } = payload;
    return { schemaVersion, cards: rows.map(projectCard), nextOffset, notesEnabled };
}

async function note(input, cancel) {
    const timeout = AbortSignal.timeout(8000);
    const request = { cache: "no-store", credentials: "same-origin", signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout };
    if (input !== undefined) Object.assign(request, { method: "PUT", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
    const response = await apiFetch("/api/agent-os/v1/notes", request);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error("Notes request failed"), { status: response.status, code: typeof data?.code === "string" ? data.code : undefined });
    if (!isNote(data)) throw new Error("Unexpected Notes response");
    const { schemaVersion, revision, text, updatedAt } = data;
    return { schemaVersion, revision, text, updatedAt };
}

// A single logical App Storage document. This is a projection of the existing
// Notes endpoint, not a file path or a capability usable by any package.
async function notesDocument(signal) {
    const { revision, text } = await note(undefined, signal);
    return { name: "Notes.txt", revision, text };
}

// This is the trusted operator shell client, not an App grant or a runtime broker.
export const OS = Object.freeze({ schemaVersion: SDK_VERSION, app: Object.freeze({ cards }), notes: Object.freeze({
    read: () => note(), save: (revision, text) => note({ revision, text })
}), storage: Object.freeze({ project: projectStorage, app: Object.freeze({ notes: notesDocument }) }) });
