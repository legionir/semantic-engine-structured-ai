"use strict";

const { createHash } = require("node:crypto");
const { SERVICE_READ } = require("./CapabilityCatalog");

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

module.exports = { digest, isProducer, isConsumer, isStaticCard, isTextWidget, validGrant, makeGrant, staticRole };
