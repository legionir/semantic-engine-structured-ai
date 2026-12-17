"use strict";

const { createHash } = require("crypto");

const SERVICE_READ = "os.service.text.read";
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const isSystem = item => item.scope.kind === "system";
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

function validGrant(manifest, grant) {
    if (grant === undefined || grant === null) return true;
    return isConsumer(manifest) && typeof grant === "object" && Object.keys(grant).length === 3 &&
        grant.serviceId === manifest.view.serviceId && grant.consumerDigest === digest(manifest) &&
        typeof grant.serviceDigest === "string" && /^[a-f0-9]{64}$/.test(grant.serviceDigest);
}

function makeGrant(consumer, producer) {
    if (!isConsumer(consumer) || !isProducer(producer) || consumer.view.serviceId !== producer.id) return null;
    return { serviceId: producer.id, consumerDigest: digest(consumer), serviceDigest: digest(producer) };
}

function displayCard(row, producers) {
    const item = row.active;
    if (!isStaticCard(item) && !isConsumer(item) && !isTextWidget(item)) return null;
    const base = { id: item.id, name: item.name, version: item.version, body: null };
    if (isTextWidget(item)) { base.kind = "widget"; base.section = item.view.section; }
    if (row.enabled === false) return { ...base, status: "disabled" };
    if (isStaticCard(item) || isTextWidget(item)) return { ...base, body: item.view.body, status: "installed" };
    const producer = producers.get(item.view.serviceId);
    if (!producer || producer.enabled === false) return { ...base, status: "service-unavailable" };
    const active = row.serviceGrant;
    if (!active || active.serviceDigest !== digest(producer.active)) return { ...base, status: "access-required" };
    return { ...base, body: producer.active.view.body, status: "installed" };
}

module.exports = { isProducer, isConsumer, validGrant, makeGrant, displayCard };
