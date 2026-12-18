const key = "structured-ai:desktop-preview:v1";
const known = new Set(["built-in:welcome", "built-in:console"]);
const allowedPins = new Set([...known, "built-in:widgets", "built-in:notifications", "built-in:system", "built-in:terminal", "built-in:files", "built-in:package-files"]);
// Notes and its private draft never enter a saved layout.
export const canSaveForOwner = id => id !== "built-in:notes";
const spaceId = /^space-([1-9][0-9]{0,3})$/;

function parse(raw) {
    if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.spaces) || !raw.spaces.length || raw.spaces.length > 6) return null;
    const unique = new Set(raw.spaces);
    if (unique.size !== raw.spaces.length || !unique.has("space-1") || !unique.has(raw.selected)) return null;
    if (raw.spaces.some(id => typeof id !== "string" || !spaceId.test(id))) return null;
    const windows = [];
    const seen = new Set();
    for (const row of Array.isArray(raw.windows) ? raw.windows.slice(0, 2) : []) {
        if (!row || !known.has(row.id) || !unique.has(row.space) || seen.has(row.id)) continue;
        const bounds = row.bounds;
        if (!bounds || ![bounds.x, bounds.y, bounds.w, bounds.h].every(value => Number.isFinite(value) && value >= 0 && value <= 10000)) continue;
        windows.push({ id: row.id, space: row.space, bounds: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }, maximized: row.maximized === true, minimized: row.minimized === true });
        seen.add(row.id);
    }
    const pins = [...new Set(Array.isArray(raw.pins) ? raw.pins : [])].filter(id => allowedPins.has(id));
    return { spaces: [...unique], selected: raw.selected, windows, pins };
}

export function loadSession() {
    try {
        const raw = globalThis.sessionStorage.getItem(key);
        return raw && raw.length <= 4096 ? parse(JSON.parse(raw)) : null;
    } catch {
        return null;
    }
}

export function saveSession({ spaces, selected, windows, pins }) {
    // Entries re-identifiable as projects, project resources or installed cards are kept in memory only.
    const preview = { schemaVersion: 1, spaces, selected, windows: windows.filter(row => known.has(row.id)), pins: pins.filter(id => allowedPins.has(id)) };
    try { globalThis.sessionStorage.setItem(key, JSON.stringify(preview)); } catch { /* browser storage can be unavailable */ }
}
