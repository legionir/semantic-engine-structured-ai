# One-package backup, local operator preview

This is the first implementation slice of [CREATOR-801](creator-portability-plan.md). It is not a creator account, browser import, full app backup, installation, or marketplace. It uses the existing private local catalog and the operator's existing filesystem permissions.

The v1 artifact contains one source-free declarative text card or packaged text widget. It includes ID, version, name, text, and for widgets the section and order. It includes the declared byte limit when present. It excludes installed state, audit history, other packages, capability/dependency requests, grants, connection fields, detached code and app data. The widget's origin `sourceId` field is not copied; the materialized manifest uses a local `portable` marker. An ID already derived from a widget ID may still identify that widget. Free text is copied verbatim. Inspect it and remove any private material before export or sharing. The checksum detects a changed artifact; it is not a signature or an assertion of authorship.

Use a trusted output folder you already own and a new filename. On Linux the commands refuse group/public-writable output folders and write mode 0600 files. They never replace an existing destination. Keep a separate copy of the source catalog if you need full installation state. Windows ACL and filesystem support still need validation.

```sh
node bin/agent-os-portable-package.js preview-export CATALOG_DIR PACKAGE_ID VERSION
node bin/agent-os-portable-package.js export CATALOG_DIR PACKAGE_ID VERSION copy.agent-os-package.json --expect-sha256 CHECKSUM
node bin/agent-os-portable-package.js inspect copy.agent-os-package.json
node bin/agent-os-portable-package.js restore-manifest copy.agent-os-package.json restored.agent-os-manifest.json --expect-sha256 CHECKSUM
```

1. Run `preview-export` for one exact current catalog ID and version. Review the definition it displays. The command does not write a file.
2. Use the displayed `sha256` to export those exact contents. If the selection or contents changed, it refuses and asks for a new review.
3. On the receiving installation, run `inspect` on the artifact. Confirm it is the definition you want. Use its `sha256` for `restore-manifest` to create a fresh standalone manifest. It carries no authority and is not registered or started. Inspect the resulting file before using any existing operator catalog commands. If the destination is occupied, choose a new path; the original is unchanged.

Unsupported or out-of-date IDs do not fall back to another catalog item. A linked Home widget, dependency-bearing card, executable app, corrupt artifact, incompatible format or artifact carrying unknown fields is refused. The tool does not connect to a widget source, network, registry service or marketplace.
