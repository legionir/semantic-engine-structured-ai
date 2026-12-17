"use strict";

const crypto = require("node:crypto");

const PREFIX = "PROVIDER_MANAGED_";
const MANAGED_NAME = /^PROVIDER_MANAGED_[a-f0-9]{22}_[a-f0-9]{24}$/;

function isReserved(name) {
    return String(name).startsWith(PREFIX);
}

/* The full normalized request base is part of the destination, not only
   the origin: two services can be routed under different paths on one host. */
function bindingFor({ id, type, baseUrl, region, apiVersion }) {
    return JSON.stringify([id, type, new URL(baseUrl).href, region || null, apiVersion || null]);
}

function boundPrefix(binding) {
    return `${PREFIX}${crypto.createHash("sha256").update(binding).digest("hex").slice(0, 22)}_`;
}

function newName(binding) {
    return `${boundPrefix(binding)}${crypto.randomBytes(12).toString("hex")}`;
}

function matches(name, binding) {
    return MANAGED_NAME.test(name) && name.startsWith(boundPrefix(binding));
}

module.exports = { isReserved, bindingFor, newName, matches };
