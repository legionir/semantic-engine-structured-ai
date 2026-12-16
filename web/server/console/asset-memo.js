"use strict";

/* Production deploys replace the process with each release, so its lifetime
   is the asset generation. Development always checks the source files. */
const { ProcessEnvironment } = require("../../../agent");
const maxEntries = 64;

function assetMemo(build) {
    const entries = new Map();
    return function prepare(root, key, { immutable = ProcessEnvironment.read("NODE_ENV") === "production" } = {}) {
        if (!immutable) return build(root, key);
        const id = JSON.stringify([root, key]);
        const hit = entries.get(id);
        if (hit) return hit;
        let pending;
        const forget = () => {
            if (entries.get(id) === pending) entries.delete(id);
        };
        pending = build(root, key, forget);
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
        entries.set(id, pending);
        pending.then(result => {
            if (!result || (Array.isArray(result) && result.length === 0)) forget();
        }, forget);
        return pending;
    };
}

module.exports = assetMemo;
