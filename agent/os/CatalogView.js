"use strict";

const { readForDisplay } = require("./PlatformStore");

async function cards(root, offset, limit) {
    // The console may only launch data-only system cards. Grants, arbitrary URLs,
    // dependencies and non-system manifests do not enter the browser preview.
    const { packages } = await readForDisplay(root);
    const eligible = packages.filter(({ active: item }) => item.scope.kind === "system" && item.type === "application" &&
        item.runtime.entry === "text-card" && item.view?.kind === "text-card" &&
        item.dependencies.length === 0 && item.capabilities.length === 0);
    eligible.sort((a, b) => a.active.id.localeCompare(b.active.id, "en-US"));
    const items = eligible.slice(offset, offset + limit).map(({ active: { id, name, version, view }, enabled }) => ({
        id, name, version, body: enabled === false ? null : view.body, status: enabled === false ? "disabled" : "installed"
    }));
    return { schemaVersion: 1, cards: items, nextOffset: offset + items.length < eligible.length ? offset + items.length : null };
}

module.exports = { cards };
