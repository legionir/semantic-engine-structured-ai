#!/usr/bin/env node
"use strict";

const path = require("node:path");
const portable = require("../agent/os/PortablePackage");

const usage = `Usage: node bin/agent-os-portable-package.js
  preview-export CATALOG_DIR PACKAGE_ID VERSION
  export CATALOG_DIR PACKAGE_ID VERSION OUTPUT.agent-os-package.json --expect-sha256 CHECKSUM
  inspect INPUT.agent-os-package.json
  restore-manifest INPUT.agent-os-package.json NEW.agent-os-manifest.json --expect-sha256 CHECKSUM
  preview-restore INPUT.agent-os-package.json CATALOG_DIR
  restore-disabled INPUT.agent-os-package.json CATALOG_DIR --expect-review REVIEW_CHECKSUM`;

async function main([operation, ...args]) {
    const [one, two, three, four, five, six] = args;
    if (operation === "preview-export" && args.length === 3) return portable.previewExport(path.resolve(one), two, three);
    if (operation === "export" && args.length === 6 && five === "--expect-sha256") {
        return portable.exportPackage(path.resolve(one), two, three, path.resolve(four), six);
    }
    if (operation === "inspect" && args.length === 1) return portable.inspectPackage(path.resolve(one));
    if (operation === "restore-manifest" && args.length === 4 && three === "--expect-sha256") {
        return portable.restoreManifest(path.resolve(one), path.resolve(two), four);
    }
    if (operation === "preview-restore" && args.length === 2) return portable.previewRestore(path.resolve(one), path.resolve(two));
    if (operation === "restore-disabled" && args.length === 4 && three === "--expect-review") {
        return portable.restoreDisabled(path.resolve(one), path.resolve(two), four);
    }
    throw new Error(usage);
}

main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error(`${error.code || "OS_PORTABLE_ERROR"}: ${error.message}`);
    process.exitCode = 1;
});
