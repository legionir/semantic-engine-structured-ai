"use strict";

const Ajv = require("ajv");
const modes = ["light", "dark"];
const digestPattern = "^[0-9a-f]{64}$";
const idPattern = "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$";
const assetId = { type: "string", pattern: idPattern, maxLength: 40 };
const color = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const bounded = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const choice = (...names) => ({ enum: names });
const record = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const text = maxLength => ({ type: "string", minLength: 1, maxLength, pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069]+$" });
const assetRule = record({
    id: assetId,
    path: { type: "string", pattern: "^assets/[a-z][a-z0-9-]{0,63}\\.(png|woff2)$" },
    mediaType: choice("image/png", "font/woff2"),
    bytes: bounded(1, 4 * 1024 * 1024),
    sha256: { type: "string", pattern: digestPattern }
});
const manifest = record({
    schemaVersion: { const: 1 }, kind: { const: "desktop-theme" },
    id: { type: "string", maxLength: 80, pattern: "^[a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9-]*)*$" },
    version: { type: "string", maxLength: 64, pattern: "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$" },
    name: text(80), author: text(100), license: text(100),
    themeContract: record({ min: { const: 1 }, max: { const: 1 } }),
    modes: { type: "array", items: choice(...modes), minItems: 2, maxItems: 2, uniqueItems: true },
    assets: { type: "array", maxItems: 32, items: assetRule }
});
const roles = {
    "surface.panel": color, "surface.canvas": color, "accent.decoration": color,
    "heading.font": assetId, "heading.size": bounded(24, 38),
    "desktop.icon": assetId, "desktop.wallpaper": assetId,
    "surface.radius": bounded(8, 24), "surface.elevation": choice("flat", "soft", "deep"),
    "surface.treatment": choice("solid", "glass"), "density.decorative": bounded(0, 6), "motion.decorative": bounded(0, 200)
};
const personalRoles = ["accent.decoration", "desktop.wallpaper", "density.decorative"];
const variants = roleSet => record(Object.fromEntries(modes.map(mode => [mode, record(roleSet, [])])));
const tokens = variants(roles);
const overrides = variants(Object.fromEntries(personalRoles.map(role => [role, roles[role]])));
const ajv = new Ajv({ ownProperties: true });

function assertRule(rule) {
    const validate = ajv.compile(rule);
    return value => {
        if (!validate(value)) throw invalid(`Schema ${ajv.errorsText(validate.errors)}`);
        return value;
    };
}

function invalid(message) { return Object.assign(new Error(message), { code: "OS_THEME_INVALID" }); }

module.exports = {
    modes, manifest, tokens, overrides, roles, personalRoles, digestPattern, invalid,
    checkManifest: assertRule(manifest), checkTokens: assertRule(tokens), checkOverrides: assertRule(overrides)
};
