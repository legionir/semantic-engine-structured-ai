"use strict";

const { reconcileInstallationPublication } = require("../../../agent/os/InstallationPublicationReview");
const [target, review] = process.argv.slice(2);
try { console.log(JSON.stringify(reconcileInstallationPublication(target, JSON.parse(review)))); }
catch (error) { console.error(error.code); process.exitCode = 1; }
