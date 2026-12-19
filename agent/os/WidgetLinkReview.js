"use strict";

// Unmounted, no-source-access WIDGET-502 candidate. The Home backend must
// remain the only future source/credential owner. Nothing here calls it or
// enables a package. All source facts and value responses are fixture-only.
const { createHash } = require("node:crypto");
const { ID_PATTERN, validate } = require("../dashboard/WidgetStore");
const { ContractError } = require("./Contracts");

const scopes = ["storeId", "sourceGeneration", "widgetId", "catalogId", "destinationId"];
const keys = ["id", "title", "section", "order", "display", "source", "fields", "items", "limit", "text"];
const fieldKeys = ["label", "path", "format", "prefix", "suffix", "currency", "decimals", "signed", "map"];
const acceptable = (object, options) => object && Object.getPrototypeOf(object) === Object.prototype && Reflect.ownKeys(object).every(key =>
    options.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(object, key) || {}, "value"));
const exact = (object, options) => acceptable(object, options) && Reflect.ownKeys(object).length === options.length;
const opaque = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}(?![\s\S])/.test(value);
const hex = value => typeof value === "string" && /^[a-f0-9]{64}(?![\s\S])/.test(value);
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const unavailable = () => new ContractError("OS_WIDGET_LINK_REVIEW", "The private linked widget candidate could not be verified. Home was not changed.");

function validScope(scope) {
    return exact(scope, scopes) && scopes.every(key => opaque(scope[key])) && ID_PATTERN.test(scope.widgetId);
}

function reviewedDefinition(scope, definition) {
    if (!validScope(scope) || !acceptable(definition, keys) ||
        !acceptable(definition.source, ["url", "refresh"]) || !Array.isArray(definition.fields) || definition.fields.length < 1 || definition.fields.length > 12 ||
        Array.from(definition.fields).some(field => !acceptable(field, fieldKeys))) throw unavailable();
    try {
        const widget = validate(definition, scope.widgetId);
        const url = new URL(widget.source.url);
        // This candidate has no channel to copy or infer credentials. Do
        // not mistake a pathname, absent query or HTTPS for authorization.
        if (url.protocol !== "https:" || url.search || url.hash || widget.link) throw unavailable();
        return { widget, scopeDigest: hash(scopes.map(key => scope[key])), definitionDigest: hash(widget) };
    } catch { throw unavailable(); }
}

function prepareWidgetLink(scope, definition) {
    const { scopeDigest, definitionDigest, widget } = reviewedDefinition(scope, definition);
    const display = widget.display, rowLimit = display === "list" ? widget.limit : 1;
    // Opaque private digests only. Do not export this descriptor to a package
    // or infer authority from it. Original data survives any future unlink.
    return { schemaVersion: 1, kind: "home-widget-link-candidate", state: "disabled", scopeDigest, definitionDigest,
        display, fieldCount: widget.fields.length, rowLimit };
}

function sameReview(old, expected) {
    return exact(old, Object.keys(expected)) && Object.keys(expected).every(key => old[key] === expected[key]) &&
        hex(old.definitionDigest) && hex(old.scopeDigest);
}

function scalar(value) {
    return value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && value.length <= 500);
}

function row(values, count) {
    return Array.isArray(values) && values.length === count && Array.from(values).every(scalar);
}

// Tests supply a bounded already projected Home response for an independently
// verified scope. This never takes raw source data, a URL, a refresh option,
// a header, or a credential. It is not delivery to a package or SDK.
function compareWidgetLinkFixture(review, scope, currentDefinition, response) {
    if (!sameReview(review, prepareWidgetLink(scope, currentDefinition))) throw unavailable();
    if (!acceptable(response, ["ok", "values", "rows", "total", "fetched_at", "stale", "error"])) throw unavailable();
    if (response.ok !== true) return { outcome: "unavailable" };
    if (response.stale === true) return { outcome: "stale-withheld" };
    const { display, fieldCount, rowLimit } = review;
    if (display === "block") {
        if (!acceptable(response, ["ok", "values", "fetched_at"]) || !row(response.values, fieldCount)) throw unavailable();
        return { outcome: "fixture-only", display, values: [...response.values] };
    }
    if (!acceptable(response, ["ok", "rows", "total", "fetched_at"]) || !Array.isArray(response.rows) || response.rows.length > rowLimit ||
        !Number.isSafeInteger(response.total) || response.total < 0 || response.total > 1048576 || response.rows.length !== Math.min(response.total, rowLimit) ||
        !Array.from(response.rows).every(values => row(values, fieldCount))) throw unavailable();
    return { outcome: "fixture-only", display, rows: response.rows.map(values => [...values]), total: response.total };
}

module.exports = { prepareWidgetLink, compareWidgetLinkFixture };
