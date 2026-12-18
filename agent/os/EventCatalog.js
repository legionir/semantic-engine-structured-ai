"use strict";

// The package audit family is separate from the existing Core bus. Project
// event IDs, redaction, retention, and delivery channels are not changed here.
const catalogActions = Object.freeze({
    registered: "Register an installed manifest",
    removed: "Remove installation metadata",
    updated: "Replace a package with a newer manifest",
    "rolled-back": "Restore the earlier installed manifest",
    enabled: "Enable an installed package",
    disabled: "Disable an installed package",
    "service-granted": "Allow the exact installed pair to use the static text capability",
    "service-revoked": "Revoke the static text capability for the installed consumer",
    "service-checked": "Record an explicit local decision check for an installed manifest"
});
const serviceCheckName = "os.package.service-checked.v1";
const packageEventNames = Object.freeze(Object.keys(catalogActions).map(action => `os.package.${action}.v1`));

const packageHistoryNames = Object.freeze(packageEventNames.filter(name => name !== serviceCheckName));

const removalName = "os.package.removed.v1";
const lifecycleNames = new Set(["registered", "removed", "updated", "rolled-back", "enabled", "disabled"].map(action => `os.package.${action}.v1`));
const isLifecycleEvent = event => lifecycleNames.has(event.name);
const activeLifecycleId = (event, version) => event && event.name !== removalName && event.payload.version === version ? event.id : null;

module.exports = { catalogActions, packageEventNames, packageHistoryNames, serviceCheckName, removalName, isLifecycleEvent, activeLifecycleId };
