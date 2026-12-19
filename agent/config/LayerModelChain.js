"use strict";

const LIMIT = 10;
const KEY = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_MODEL_CHAIN$/;
const keyFor = role => `ENDPOINT_${role}_MODEL_CHAIN`;

/* Store provider/model refs only. Do not accept legacy specs, credentials,
   arbitrary endpoints, or implicit primary-provider routing in this setting. */
function parse(value, key) {
    if (value === undefined || value === null || value === "") return [];
    const reject = reason => { throw new Error(`${key}: ${reason}`); };
    if (typeof value !== "string" || value.length > 8192) reject("Use a JSON list of provider/model references.");
    let refs;
    try { refs = JSON.parse(value); }
    catch { reject("Use a JSON list of provider/model references."); }
    if (!Array.isArray(refs) || refs.length > LIMIT) reject(`Use a list of at most ${LIMIT} models.`);
    for (const ref of refs) {
        if (typeof ref !== "string" || ref.length > 512 || /\s/.test(ref) || !/^[a-z0-9_-]+\/[^\s\x00-\x1f\x7f]+$/.test(ref) ||
            ref.startsWith("default/") || ref.includes("://") || ref.includes("${")) {
            reject("Each entry must be a provider/model reference, without credentials or URLs.");
        }
    }
    if (new Set(refs).size !== refs.length) reject("Each model can appear only once per provider.");
    return refs;
}

/* Only roles with a chain opt in. Empty (including []) restores legacy behavior. */
function read(settings, role) {
    const key = keyFor(role);
    const value = settings.get(key);
    // Lightweight injected legacy stores may return a sentinel for unknown keys.
    if (typeof settings.definitionOf !== "function" && (typeof value !== "string" || !value.startsWith("["))) return [];
    return parse(value, key);
}

module.exports = { KEY, LIMIT, keyFor, parse, read };
