"use strict";

const { readForDisplay } = require("./PlatformStore");

async function cards(root, offset, limit) {
    // The console may only launch data-only system cards. Grants, arbitrary URLs,
    // dependencies and non-system manifests do not enter the browser preview.
    const { packages } = await readForDisplay(root);
    const eligible = packages.map(row => row.active).filter(item => item.scope.kind === "system" && item.type === "application" &&
        item.runtime.entry === "text-card" && item.view?.kind === "text-card" &&
        item.dependencies.length === 0 && item.capabilities.length === 0);
    eligible.sort((a, b) => a.id.localeCompare(b.id, "en-US"));
    const items = eligible.slice(offset, offset + limit).map(({ id, name, version, view }) => ({ id, name, version, body: view.body }));
    return { schemaVersion: 1, cards: items, nextOffset: offset + items.length < eligible.length ? offset + items.length : null };
}

module.exports = { cards };
