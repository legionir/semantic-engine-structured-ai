"use strict";

const { modes, checkOverrides, invalid } = require("./Schema");
const { bindAssets, fileDigest, limits } = require("./Package");
const { sha256 } = require("./Assets");

const version = 1;
const fonts = (id, asset) => `os-theme-${id}-${asset}`;
const url = (asset, extension) => `url("./${asset}.${extension}")`;
const shadows = { flat: "none", soft: "0 5px 18px rgb(5 10 30 / .18)", deep: "0 10px 36px rgb(5 10 30 / .32)" };
const declarations = {
    "surface.panel": ["--os-theme-panel", x => x.toLowerCase()],
    "surface.canvas": ["--os-theme-canvas", x => x.toLowerCase()],
    "accent.decoration": ["--os-theme-accent", x => x.toLowerCase()],
    "heading.font": ["--os-theme-heading-font", (x, id) => `"${fonts(id, x)}", var(--sans)`],
    "heading.size": ["--os-theme-heading-size", x => `${x}px`],
    "desktop.icon": ["--os-theme-icon", x => url(x, "png")],
    "desktop.wallpaper": ["--os-theme-wallpaper", x => url(x, "png")],
    "surface.radius": ["--os-theme-radius", x => `${x}px`],
    "surface.elevation": ["--os-theme-elevation", x => shadows[x]],
    "surface.treatment": ["--os-theme-glass", x => x === "glass" ? "14%" : "0%"],
    "density.decorative": ["--os-theme-decoration-inset", x => `${x}px`],
    "motion.decorative": ["--os-theme-decoration-motion", x => `${x}ms`]
};
const keys = Object.keys(declarations);
const empty = () => ({ light: {}, dark: {} });

function normalized(overrides) {
    checkOverrides(overrides);
    return Object.fromEntries(modes.map(mode => [mode, Object.fromEntries(keys.filter(key => Object.hasOwn(overrides[mode], key))
        .map(key => [key, overrides[mode][key]?.startsWith?.("#") ? overrides[mode][key].toLowerCase() : overrides[mode][key]]))]));
}

function emit(theme, overrides = empty(), scope = null) {
    const personalized = normalized(overrides);
    const variants = Object.fromEntries(modes.map(mode => [mode, { ...theme.tokens[mode], ...personalized[mode] }]));
    bindAssets(variants, theme.assets);
    // Keep the shipped text, focus and status colors. Bound surfaces by the
    // worst RGB endpoints; any tint on text surfaces stays in this envelope.
    for (const mode of modes) for (const role of ["surface.panel", "surface.canvas"]) {
        const color = variants[mode][role];
        if (color && color.slice(1).match(/../g).map(x => parseInt(x, 16)).some(n => mode === "dark" ? n > 38 : n < 231)) {
            throw invalid(`${mode}.${role} must stay within the shell contrast envelope (dark channels 0–38, light 231–255).`);
        }
    }
    const id = sha256(JSON.stringify([version, theme.sourceDigest, personalized]));
    const mountId = scope === null ? id : sha256(JSON.stringify([id, scope]));
    const references = new Set();
    const lines = [`/* Agent OS Desktop theme compiler v${version}. */`];
    for (const mode of modes) {
        const font = variants[mode]["heading.font"];
        if (font) references.add(font);
    }
    for (const font of [...references].sort()) {
        lines.push(`@font-face { font-family: "${fonts(mountId, font)}"; src: ${url(font, "woff2")} format("woff2"); font-display: swap; }`);
    }
    for (const mode of modes) {
        const root = mode === "light" ? ':root[data-theme="light"]' : ':root:not([data-theme="light"])';
        lines.push(`@media (forced-colors: none) {`, `  ${root} [data-os-look="${mountId}"] {`);
        for (const role of keys) {
            const [name, format] = declarations[role];
            const value = variants[mode][role];
            if (["desktop.icon", "desktop.wallpaper"].includes(role) && value !== undefined) references.add(value);
            lines.push(`    ${name}: ${value === undefined ? "initial" : format(value, mountId)};`);
        }
        lines.push("  }", "}");
    }
    const css = Buffer.from(`${lines.join("\n")}\n`);
    if (css.length > limits.css) throw invalid("Compiled CSS exceeds its limit.");
    return { id, mountId, css, integrity: `sha256-${Buffer.from(sha256(css), "hex").toString("base64")}`, overrides: personalized,
        assets: [...references].sort().map(id => theme.assets.get(id)) };
}

function verifyCompiled(theme) {
    const artifact = emit(theme);
    if (!theme.files.get("compiled/theme.css")?.equals(artifact.css)) throw invalid("compiled/theme.css differs from the canonical output. Run theme build.");
    return { ...artifact, digest: fileDigest(theme.files) };
}

module.exports = { version, emit, verifyCompiled };
