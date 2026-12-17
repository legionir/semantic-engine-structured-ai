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
    "service-revoked": "Revoke the static text capability for the installed consumer"
});
const packageEventNames = Object.freeze(Object.keys(catalogActions).map(action => `os.package.${action}.v1`));

module.exports = { catalogActions, packageEventNames };
