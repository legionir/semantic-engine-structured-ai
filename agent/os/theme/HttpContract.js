"use strict";

const { object, oneOf } = require("../DomainSchemas");
const { digestPattern, overrides } = require("./Schema");

function routes({ contract, read, versioned, versionedErrors, compareAndSave }) {
    const pattern = pattern => ({ type: "string", pattern });
    const text = maxLength => ({ type: "string", minLength: 1, maxLength });
    const nullable = value => ({ anyOf: [value, { type: "null" }] });
    const array = (items, maxItems) => ({ type: "array", items, maxItems });
    const digest = pattern(digestPattern);
    const revision = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 };
    const sri = pattern("^sha256-[a-zA-Z0-9+/]{43}=$");
    const ticket = pattern("^[a-f0-9]{48}$");
    const href = { ...pattern("^/api/agent-os/v1/appearance/(desktop|project/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127})/files/[a-f0-9]{64}/[a-f0-9]{64}/[a-z0-9.-]+$"), maxLength: 360 };
    const name = text(80);
    const version = pattern("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$");
    const publicView = object({ id: digest, mountId: digest, bundle: digest, name, version, overrides,
        css: href, integrity: sri, assets: array(object({ id: text(40), mime: oneOf("image/png", "font/woff2"), href, integrity: sri }), 6) });
    const schema = versioned({ revision, current: nullable(publicView), builtIn: { type: "boolean" }, reason: nullable(text(240)),
        canRollback: { type: "boolean" }, catalog: array(object({ id: text(80), name, version, digest,
            reviewId: text(80), themeContract: { const: 1 }, status: { const: "eligible" } }), 64) });
    const previewBody = { oneOf: [object({ revision, action: { const: "activate" }, bundle: digest, overrides }),
        object({ revision, action: { const: "rollback" }, bundle: { type: "null" }, overrides: { type: "null" } })] };
    const previewResult = versioned({ revision, ticket, preview: nullable(publicView), fallback: nullable(oneOf("builtin", "inherit")) });
    const errors = versionedErrors({ 400: "OS_THEME_INVALID", 403: "OS_THEME_FORBIDDEN", 404: "OS_THEME_UNAVAILABLE OS_THEME_SCOPE OS_THEME_DISABLED",
        409: "OS_THEME_CONFLICT RUN_LOCKED", 413: "OS_THEME_SIZE", 415: "OS_THEME_MEDIA", 503: "OS_THEME_STORAGE" });
    const write = { mediaType: "application/json", query: object({}), maxJsonBytes: 4096 };
    return Object.fromEntries([false, true].flatMap(project => {
        const auth = project ? "owner-password-session-and-exact-project-read" : "owner-password-session";
        const scope = `/api/agent-os/v1/appearance/${project ? "project/:projectId" : "desktop"}`;
        const key = project ? "themeProject" : "themeDesktop";
        const body = { oneOf: [object({ revision, action: { const: "commit" }, ticket }),
            object({ revision, action: oneOf("builtin", project ? "inherit" : "reset"), ticket: { type: "null" } })] };
        return [
            [key, read(scope, auth, schema, errors, object({}))],
            [`${key}Preview`, contract("POST", `${scope}/preview`, auth, previewResult, errors, { ...write, body: previewBody, mode: "transient-review", replay: "new-ticket" })],
            [`${key}Save`, contract("PUT", scope, auth, schema, errors, { ...compareAndSave, ...write, body, unchanged: "audit-and-increment" })],
            [`${key}File`, { ...read(`${scope}/files/:bundle/:effective/:file`, auth, { type: "string" }, errors, object({})),
                successMediaTypes: ["text/css; charset=utf-8", "image/png", "font/woff2"], privateNoStore: true }]
        ];
    }));
}

module.exports = { routes };
