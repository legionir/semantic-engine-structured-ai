"use strict";

const { readForDisplay } = require("./PlatformStore");
const { serviceCheckName } = require("./EventCatalog");
const { isProducer } = require("./CapabilityManifests");
const { displayCard } = require("./CapabilityService");

async function cards(root, offset, limit, query = "") {
    // Admin-only caller already checked by the route. Only pure system views.
    const { packages } = await readForDisplay(root);
    const producers = new Map(packages.filter(row => isProducer(row.active)).map(row => [row.active.id, row]));
    const eligible = packages.map(row => displayCard(row, producers)).filter(row => row && (!query || row.name.toLowerCase().includes(query) || row.id.includes(query)));
    eligible.sort((a, b) => Number(b.id === query) - Number(a.id === query) || a.id.localeCompare(b.id, "en-US"));
    const items = eligible.slice(offset, offset + limit);
    return { schemaVersion: 1, cards: items, nextOffset: offset + items.length < eligible.length ? offset + items.length : null };
}

async function cardsForDesktop(root, ids) {
    const { packages } = await readForDisplay(root);
    const producers = new Map(packages.filter(row => isProducer(row.active)).map(row => [row.active.id, row]));
    return packages.filter(row => ids.has(row.active.id)).map(row => displayCard(row, producers)).filter(row => row?.status === "installed");
}

async function packageHistory(root) {
    const { packages, events } = await readForDisplay(root);
    const producers = new Map(packages.filter(row => isProducer(row.active)).map(row => [row.active.id, row]));
    const launchable = new Set(packages.map(row => displayCard(row, producers)).filter(row => row?.status === "installed").map(row => row.id));
    const seen = new Set();
    const rows = [];
    for (let index = events.length - 1; index >= 0; index--) {
        const event = events[index];
        if (event.name === serviceCheckName || event.scope.kind !== "system" || event.at > 8640000000000000 || seen.has(event.id)) continue;
        seen.add(event.id);
        const { id, name, at, actor, payload } = event;
        rows.push({ id, name, at, actor, source: "catalog", packageId: payload.packageId, version: payload.version,
            findInLauncher: launchable.has(payload.packageId) });
        if (rows.length > 20) break;
    }
    return { schemaVersion: 1, events: rows.slice(0, 20), truncated: rows.length > 20 };
}

module.exports = { cards, packageHistory, cardsForDesktop };
