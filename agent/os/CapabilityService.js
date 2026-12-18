"use strict";

const { catalog, lookup, SERVICE_READ } = require("./CapabilityCatalog");
const { isProducer, isConsumer, isStaticCard, isTextWidget } = require("./CapabilityManifests");
const { installedIdentity } = require("./PlatformStore");

function result(decision, reason, capability = SERVICE_READ) {
    return { policyVersion: catalog.schemaVersion, capability, decision, reason };
}

// Catalog IDs, manifest data and grant-shaped objects are not identities by
// themselves. Both rows must come from the same checked installed snapshot.
function checkCapability(name, consumer, producer) {
    const policy = lookup(name);
    const requester = installedIdentity(consumer);
    if (!policy || policy.name !== SERVICE_READ || !requester || !isConsumer(consumer.active)) {
        return result("deny", "unsupported-request", policy?.name ?? null);
    }
    if (consumer.enabled === false) return result("deny", "consumer-inactive");
    const target = installedIdentity(producer);
    if (!target || target.snapshot !== requester.snapshot || !isProducer(producer.active) || producer.enabled === false ||
        producer.active.id !== consumer.active.view.serviceId) return result("deny", "service-unavailable");
    const grant = consumer.serviceGrant;
    if (!grant || grant.consumerDigest !== requester.digest || grant.serviceDigest !== target.digest) {
        return result("approval", "exact-grant-required");
    }
    return result("allow", "exact-grant");
}

function displayCard(row, producers) {
    const item = row.active;
    if (!isStaticCard(item) && !isConsumer(item) && !isTextWidget(item)) return null;
    const base = { id: item.id, name: item.name, version: item.version, body: null };
    if (isTextWidget(item)) { base.kind = "widget"; base.section = item.view.section; }
    if (row.enabled === false) return { ...base, status: "disabled" };
    if (isStaticCard(item) || isTextWidget(item)) return { ...base, body: item.view.body, status: "installed" };
    const producer = producers.get(item.view.serviceId);
    const { decision } = checkCapability(SERVICE_READ, row, producer);
    if (decision === "allow") return { ...base, body: producer.active.view.body, status: "installed" };
    return { ...base, status: decision === "approval" ? "access-required" : "service-unavailable" };
}

module.exports = { displayCard, checkCapability, result };
