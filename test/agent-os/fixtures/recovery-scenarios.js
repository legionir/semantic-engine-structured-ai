"use strict";

const catalog = require("../../../agent/os/Catalog");
const catalogStore = require("../../../agent/os/PlatformStore");
const notes = require("../../../agent/os/Notes");
const desktop = require("../../../agent/os/OwnerDesktop");
const manifest = require("../../../docs/agent-os/example-card.json");
const provider = require("../../../docs/agent-os/example-service.json");
const consumer = require("../../../docs/agent-os/example-service-card.json");

const old = { ...manifest, version: "1.0.0" };
const next = { ...manifest, version: "1.1.0" };
const meta = { actor: "local-fixture", correlationId: "store-recovery-fixture" };
const layout = pins => ({ spaces: ["space-1", "space-2"], selected: "space-2",
    windows: [{ id: "built-in:system", space: "space-2", bounds: { x: 18, y: 21, w: 365, h: 310 }, minimized: true, maximized: false }], pins });
const noteDraft = { revision: 1, text: "New fixture line\r\nSecond line" };
const desktopDraft = { revision: 1, layout: layout(["built-in:system", "built-in:welcome"]), restoreOnSignIn: true };

const stores = {
    catalog: {
        file: "catalog.json",
        seed: root => catalog.register(root, old, meta),
        read: catalogStore.read,
        update: (root, phase) => catalog.register(root, next, { ...meta, correlationId: `store-recovery-${phase}` }),
        compare(row) {
            const [entry] = row.packages;
            return [entry.active.version, entry.previous?.version ?? null, row.events.map(event => event.name)];
        },
        before: [old.version, null, ["os.package.registered.v1"]],
        after: [next.version, old.version, ["os.package.registered.v1", "os.package.updated.v1"]]
    },
    notes: {
        file: "notes.json",
        seed: root => notes.save(root, { revision: 0, text: "Old fixture line" }),
        read: notes.read,
        update: root => notes.save(root, noteDraft),
        replay: root => notes.save(root, { ...noteDraft, revision: 2 }),
        conflict: "OS_NOTES_CONFLICT",
        compare: row => [row.revision, row.text],
        before: [1, "Old fixture line"],
        after: [2, "New fixture line\nSecond line"]
    },
    owner: {
        file: "desktop.json",
        seed: root => desktop.save({ revision: 0, layout: layout(["built-in:welcome"]), restoreOnSignIn: false }, root),
        read: desktop.read,
        update: root => desktop.save(desktopDraft, root),
        replay: root => desktop.save({ ...desktopDraft, revision: 2 }, root),
        conflict: "OS_OWNER_DESKTOP_CONFLICT",
        compare: row => [row.revision, row.layout, row.restoreOnSignIn],
        before: [1, layout(["built-in:welcome"]), false],
        after: [2, desktopDraft.layout, true]
    }
};

const replacement = { ...provider, version: "2.0.0", view: { ...provider.view, body: "Replacement fixture text." } };
const secondConsumer = { ...consumer, id: "sample.second-service-card", name: "Second service card" };
const otherProvider = { ...provider, id: "sample.independent-service", view: { ...provider.view, body: "Independent fixture text." } };
const otherConsumer = { ...consumer, id: "sample.independent-card", view: { ...consumer.view, serviceId: otherProvider.id }, dependencies: [otherProvider.id] };
const serviceUpgrade = {
    provider, replacement, consumers: [consumer, secondConsumer], otherProvider, otherConsumer,
    seed(root, rollback) {
        for (const item of [provider, consumer, secondConsumer, otherProvider, otherConsumer]) catalog.register(root, item, meta);
        if (rollback) catalog.register(root, replacement, meta);
        for (const item of [consumer, secondConsumer, otherConsumer]) catalog.serviceAccess(root, item, true, meta);
    },
    act(root, rollback, expectedLifecycle) {
        if (rollback) return catalog.rollback(root, replacement, meta, { expectedLifecycle });
        return catalog.register(root, replacement, meta, { expectedLifecycle });
    }
};

module.exports = { stores, manifest, serviceUpgrade };
