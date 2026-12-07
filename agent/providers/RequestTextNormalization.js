"use strict";

function normalizeRequestText(value) {

    if (typeof value === "string") return value.replace(/\r\n/g, "\n");
    if (Array.isArray(value)) return value.map(normalizeRequestText);
    if (!value || typeof value !== "object") return value;

    const normalized = Object.create(Object.getPrototypeOf(value));

    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
        if (Object.prototype.hasOwnProperty.call(descriptor, "value")) {
            descriptor.value = normalizeRequestText(descriptor.value);
        }
        Object.defineProperty(normalized, key, descriptor);
    }

    return normalized;
}

module.exports = normalizeRequestText;
