import { apiFetch } from "../app/auth-transport.js";

async function cards(offset = 0, term = "", cancel) {
    const query = new URLSearchParams({ offset: String(offset), limit: "50" });
    if (term) query.set("q", term);
    const timeout = AbortSignal.timeout(8000);
    const response = await apiFetch(`/api/agent-os/v1/cards?${query}`, {
        cache: "no-store", credentials: "same-origin", signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout
    });
    if (response.status === 403 || response.status === 404) return { schemaVersion: 1, cards: [], nextOffset: null, notesEnabled: false, catalogAvailable: false };
    if (!response.ok) throw new Error("Agent OS cards unavailable");
    const payload = await response.json();
    if (payload.schemaVersion !== 1 || !Array.isArray(payload.cards)) throw new Error("Unsupported Agent OS cards contract");
    return payload;
}

async function note(input) {
    const request = { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) };
    if (input !== undefined) Object.assign(request, { method: "PUT", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
    const response = await apiFetch("/api/agent-os/v1/notes", request);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error("Notes request failed"), { code: data.code });
    if (data.schemaVersion !== 1 || !Number.isSafeInteger(data.revision) || typeof data.text !== "string") throw new Error("Unexpected Notes response");
    return data;
}

export const OS = Object.freeze({ schemaVersion: 1, app: Object.freeze({ cards }), notes: Object.freeze({
    read: () => note(), save: (revision, text) => note({ revision, text })
}) });
