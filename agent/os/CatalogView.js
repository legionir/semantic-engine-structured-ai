"use strict";

const { readForDisplay } = require("./PlatformStore");
const { isProducer, displayCard } = require("./CapabilityService");

async function cards(root, offset, limit, query = "") {
    // Admin-only caller already checked by the route. Only pure system views.
    const { packages } = await readForDisplay(root);
    const producers = new Map(packages.filter(row => isProducer(row.active)).map(row => [row.active.id, row]));
    const eligible = packages.map(row => displayCard(row, producers)).filter(row => row && (!query || row.name.toLowerCase().includes(query) || row.id.includes(query)));
    eligible.sort((a, b) => a.id.localeCompare(b.id, "en-US"));
    const items = eligible.slice(offset, offset + limit);
    return { schemaVersion: 1, cards: items, nextOffset: offset + items.length < eligible.length ? offset + items.length : null };
}

module.exports = { cards };
