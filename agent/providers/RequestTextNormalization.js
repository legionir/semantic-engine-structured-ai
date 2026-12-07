"use strict";

function normalizeRequestText(value) {

    if (typeof value === "string") return value.replace(/\r\n/g, "\n");
    if (Array.isArray(value)) return value.map(normalizeRequestText);
    if (!value || typeof value !== "object") return value;

    for (const [key, child] of Object.entries(value)) {
        value[key] = normalizeRequestText(child);
    }

    return value;
}

module.exports = normalizeRequestText;
