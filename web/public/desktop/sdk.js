import { apiFetch } from "../app/auth-transport.js";

async function cards(offset = 0) {
    const query = new URLSearchParams({ offset: String(offset), limit: "50" });
    const response = await apiFetch(`/api/agent-os/v1/cards?${query}`, { cache: "no-store", credentials: "same-origin" });
    if (response.status === 403 || response.status === 404) return { schemaVersion: 1, cards: [], nextOffset: null };
    if (!response.ok) throw new Error("Agent OS cards unavailable");
    const payload = await response.json();
    if (payload.schemaVersion !== 1 || !Array.isArray(payload.cards)) throw new Error("Unsupported Agent OS cards contract");
    return payload;
}

export const OS = Object.freeze({ schemaVersion: 1, app: Object.freeze({ cards }) });
