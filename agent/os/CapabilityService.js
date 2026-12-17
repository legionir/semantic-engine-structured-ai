"use strict";

const { createHash } = require("crypto");

const { catalog, lookup, SERVICE_READ } = require("./CapabilityCatalog");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const isSystem = item => item?.scope?.kind === "system";
const noRequests = item => item.capabilities.length === 0 && item.dependencies.length === 0;

function isProducer(item) {
    return isSystem(item) && item.type === "service" && item.runtime.entry === "text-service" &&
        item.view?.kind === "text-service" && noRequests(item);
}

function isConsumer(item) {
    return isSystem(item) && item.type === "application" && item.runtime.entry === "service-card" && item.view?.kind === "service-card" &&
        item.capabilities.length === 1 && item.capabilities[0] === SERVICE_READ &&
        item.dependencies.length === 1 && item.dependencies[0] === item.view.serviceId;
}

function isStaticCard(item) {
    return isSystem(item) && item.type === "application" && item.runtime.entry === "text-card" && item.view?.kind === "text-card" && noRequests(item);
}

function isTextWidget(item) {
    return isSystem(item) && item.type === "widget" && item.runtime.entry === "text-widget" && item.view?.kind === "text-widget" && noRequests(item);
}

// Keep version updates of an existing static package in the same renderer
// contract. A metadata-only record can still be registered or updated.
function staticRole(item) {
    if (isProducer(item)) return "text-service";
    if (isConsumer(item)) return "service-card";
    if (isStaticCard(item)) return "text-card";
    if (isTextWidget(item)) return "text-widget";
    return null;
}

function validGrant(manifest, grant) {
    if (grant === undefined || grant === null) return true;
    return isConsumer(manifest) && typeof grant === "object" && Object.keys(grant).length === 3 &&
        ["serviceId", "consumerDigest", "serviceDigest"].every(key => Object.hasOwn(grant, key)) && grant.serviceId === manifest.view.serviceId && grant.consumerDigest === digest(manifest) &&
        typeof grant.serviceDigest === "string" && /^[a-f0-9]{64}$/.test(grant.serviceDigest);
}

function makeGrant(consumer, producer) {
    if (!isConsumer(consumer) || !isProducer(producer) || consumer.view.serviceId !== producer.id) return null;
    return { serviceId: producer.id, consumerDigest: digest(consumer), serviceDigest: digest(producer) };
}

function result(decision, reason, capability = SERVICE_READ) {
    return { policyVersion: catalog.schemaVersion, capability, decision, reason };
}

// Rows are validated catalog snapshots. Project/session settings and UI input
// cannot override these checks or supply a grant. Approval never yields text.
function checkCapability(name, consumer, producer) {
    const policy = lookup(name);
    if (!policy || policy.name !== SERVICE_READ || !isConsumer(consumer?.active)) {
        return result("deny", "unsupported-request", policy?.name ?? null);
    }
    if (consumer.enabled === false) return result("deny", "consumer-inactive");
    if (!isProducer(producer?.active) || producer.enabled === false || producer.active.id !== consumer.active.view.serviceId) {
        return result("deny", "service-unavailable");
    }
    const active = consumer.serviceGrant;
    if (!active || !validGrant(consumer.active, active) || active.serviceDigest !== digest(producer.active)) {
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

module.exports = { isProducer, isConsumer, validGrant, makeGrant, displayCard, checkCapability, result, staticRole };
