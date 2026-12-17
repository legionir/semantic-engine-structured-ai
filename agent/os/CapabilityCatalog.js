"use strict";

const SERVICE_READ = "os.service.text.read";
const catalog = Object.freeze({
    schemaVersion: 1,
    capabilities: Object.freeze({
        [SERVICE_READ]: Object.freeze({ name: SERVICE_READ, scope: "system", risk: "low", defaultDecision: "deny",
            approval: "local-operator", effect: "read-installed-static-text" })
    })
});

const serviceDecisions = Object.freeze({
    allow: Object.freeze(["exact-grant"]),
    approval: Object.freeze(["exact-grant-required"]),
    deny: Object.freeze(["unsupported-request", "consumer-inactive", "service-unavailable", "manifest-mismatch"])
});

function lookup(name) {
    return typeof name === "string" && Object.hasOwn(catalog.capabilities, name) ? catalog.capabilities[name] : null;
}

module.exports = { catalog, lookup, SERVICE_READ, serviceDecisions };
