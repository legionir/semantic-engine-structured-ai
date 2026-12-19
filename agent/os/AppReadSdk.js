"use strict";

// Unmounted App-side contract. A declaration narrows what is exposed; only
// the operator-owned transport's Runtime Broker can authorize a read.
const { APP_OWNED_READ, isAppOwnedReadLabel } = require("./AppOwnedReadPolicy");
const { validate } = require("./Contracts");
const sdkVersion = 1;
const limit = 64 * 1024;
const resultOnly = new Set(["denied", "missing", "approval-required"]);
const refused = () => ({ outcome: "denied" });

function createAppReadSdk(declaration, invoke) {
    const manifest = validate("manifest", declaration);
    if (manifest.sdkVersion !== sdkVersion || manifest.type !== "application" || manifest.scope.kind !== "project" ||
        manifest.runtime.kind !== "declarative" || manifest.runtime.entry !== "text-card" || manifest.view?.kind !== "text-card" ||
        manifest.dependencies.length !== 0 || manifest.capabilities.length !== 1 ||
        manifest.capabilities[0] !== APP_OWNED_READ || typeof invoke !== "function") throw new Error("Unsupported private App read SDK declaration.");
    return Object.freeze({ sdkVersion, storage: Object.freeze({ app: Object.freeze({
        async read(item) {
            if (!isAppOwnedReadLabel(item)) return refused();
            let reply;
            try { reply = await invoke({ capability: APP_OWNED_READ, item }); }
            catch { return refused(); }
            if (!reply || Object.getPrototypeOf(reply) !== Object.prototype) return refused();
            if (Object.keys(reply).length === 1 && Object.hasOwn(reply, "outcome") && resultOnly.has(reply.outcome)) return { outcome: reply.outcome };
            if (Object.keys(reply).length === 2 && Object.hasOwn(reply, "outcome") && reply.outcome === "read" && Object.hasOwn(reply, "bytes") &&
                reply.bytes instanceof Uint8Array && reply.bytes.length <= limit) return { outcome: "read", bytes: Buffer.from(reply.bytes) };
            return refused();
        }
    }) }) });
}

module.exports = { createAppReadSdk };
