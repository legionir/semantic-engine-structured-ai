"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { build } = require("../../../agent/os/theme/Maker");
const glass = path.resolve(__dirname, "../../../themes/agent-os-glass");
const neutral = () => ({ light: {}, dark: {} });
const manifest = (version = "1.0.0") => ({
    schemaVersion: 1, kind: "desktop-theme", id: "fixture.orchard", name: "Orchard", author: "Test fixture", version,
    license: "MIT", themeContract: { min: 1, max: 1 }, modes: ["light", "dark"], assets: []
});
const tokens = {
    light: { "surface.panel": "#fff9f3", "surface.canvas": "#fff8f3", "accent.decoration": "#9a610d", "surface.radius": 9 },
    dark: { "surface.panel": "#222221", "surface.canvas": "#222201", "accent.decoration": "#d1e849", "surface.radius": 9 }
};
function fixture(directory, version) {
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest(version)));
    fs.writeFileSync(path.join(directory, "tokens.json"), JSON.stringify(tokens));
    return build(directory);
}
module.exports = { glass, neutral, manifest, tokens, fixture };
