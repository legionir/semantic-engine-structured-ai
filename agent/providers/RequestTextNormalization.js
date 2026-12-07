"use strict";

function normalizeRequestText(value, seen = new WeakSet()) {

    if (typeof value === "string") return value.replace(/\r\n/g, "\n");
    if (!value || typeof value !== "object") return value;
    if (seen.has(value)) return value;

    seen.add(value);

    if (Array.isArray(value)) {
        return value.map(item => normalizeRequestText(item, seen));
    }

    for (const [key, child] of Object.entries(value)) {
        value[key] = normalizeRequestText(child, seen);
    }

    return value;
}

module.exports = normalizeRequestText;
