# One-package backup, local operator preview

This is the first implementation slice of [CREATOR-801](creator-portability-plan.md). The browser can process files you already hold. The separate operator CLI can explicitly restore a newly disabled catalog entry. Neither verifies creator ownership, restores executable app data, or publishes to a marketplace. The [private draft backend](creator-draft-boundary.md) is a separate fixture-verified ownership prerequisite and is not exposed in either workflow.

## Package Files window

On Desktop, open **Package Files** and choose a local JSON file. Use a supported static app/widget manifest, a source-free Home text widget definition, or an existing portable backup. The window reads only the file you pick. After reviewing the contents, choose **Prepare** and then **Save** to download the backup or recovered standalone manifest. For a Home text widget file, the restored manifest is a declarative package definition, not a new Home widget. No installed catalog contents are read or changed by this window. You do not need admin rights to process a file you already hold.

Use HTTPS or localhost so the browser can check SHA-256. A failed checksum, damaged JSON, or unsupported app/widget produces no copy. Closing, minimizing, or selecting another file discards the in-memory preview and revokes the prepared download link. The browser does not store a history of these files or upload them to the server.

## Local operator CLI

The CLI uses the existing private local catalog and the operator's existing filesystem permissions.

The v1 artifact contains one source-free declarative text card or packaged text widget. It includes ID, version, name, text, and for widgets the section and order. It includes the declared byte limit when present. It excludes installed state, audit history, other packages, capability/dependency requests, grants, connection fields, detached code and app data. The widget's origin `sourceId` field is not copied; the materialized manifest uses a local `portable` marker. An ID already derived from a widget ID may still identify that widget. Free text is copied verbatim. Inspect it and remove any private material before export or sharing. The checksum detects a changed artifact; it is not a signature or an assertion of authorship.

Use a trusted output folder you already own and a new filename. On Linux the commands refuse group/public-writable output folders and write mode 0600 files. They never replace an existing destination. Keep a separate copy of the source catalog if you need full installation state. Windows ACL and filesystem support still need validation.

```sh
node bin/agent-os-portable-package.js preview-export CATALOG_DIR PACKAGE_ID VERSION
node bin/agent-os-portable-package.js export CATALOG_DIR PACKAGE_ID VERSION copy.agent-os-package.json --expect-sha256 CHECKSUM
node bin/agent-os-portable-package.js inspect copy.agent-os-package.json
node bin/agent-os-portable-package.js restore-manifest copy.agent-os-package.json restored.agent-os-manifest.json --expect-sha256 CHECKSUM
node bin/agent-os-portable-package.js preview-restore copy.agent-os-package.json DESTINATION_CATALOG
node bin/agent-os-portable-package.js restore-disabled copy.agent-os-package.json DESTINATION_CATALOG --expect-review REVIEW_CHECKSUM
```

1. Run `preview-export` for one exact current catalog ID and version. Review the definition it displays. The command does not write a file.
2. Use the displayed `sha256` to export those exact contents. If the selection or contents changed, it refuses and asks for a new review.
3. On the receiving installation, run `inspect` on the artifact. Confirm it is the definition you want. Use its `sha256` for `restore-manifest` to create a fresh standalone manifest. It carries no authority and is not registered or started. Inspect the resulting file before using any existing operator catalog commands. If the destination is occupied, choose a new path; the original is unchanged.
4. Or run `preview-restore` for the exact destination catalog, which can be an existing valid catalog or an existing empty directory. It shows the package and destination. Use its **destination-bound** `reviewSha256` (not the artifact's `sha256`) to `restore-disabled`. The transaction only registers a new, disabled row and records its normal `registered` audit event. It refuses any existing ID in that scope, including an identical package. If the directory was replaced or the artifact changed, review the new state first. Restoring does not enable the item, apply grants or run code. The separate existing operator enable action is required before it appears as usable.

Unsupported or out-of-date IDs do not fall back to another catalog item. A linked Home widget, dependency-bearing card, executable app, corrupt artifact, incompatible format or artifact carrying unknown fields is refused. The tool does not connect to a widget source, network, registry service or marketplace.

## Check the extracted private candidate

The [private packed-headless fixture](release-checklist.md#compare-the-private-runtime-only-candidate) runs the portable CLI from the extracted candidate. It exports exactly one synthetic static card from a separate source catalog, checks the archive contents, refuses a bad checksum or a review tied to another directory, and registers the selected version as disabled. The existing destination rows and prior audit records stay unchanged. A replay is refused. On both Core boots, the restored launcher entry is disabled and its body is withheld; a project-scoped token cannot read the operator cards or validation views or write the Notes document. This is local operator evidence, not authenticated creator ownership, a marketplace operation or Windows filesystem proof.
