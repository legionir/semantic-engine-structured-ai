# Package manifest v1

An Agent OS package manifest is UTF-8 JSON. The `schemaVersion` and `sdkVersion` are both `1`. Choose a stable lowercase ID and a release version in `major.minor.patch` form. Package IDs are unique within an exact Registry scope, so an ID can appear in a different user or project scope without sharing its installation. See the [domain schema](domain-contracts.md) and [four complete examples](package-manifest-v1-examples.json).

Use `type: application`, `widget`, `extension` or `service`. The v1 runtime accepts only `kind: declarative` and a symbolic `entry`. An entry is not a file path, command, URL or executable module. Only the existing known text/card/widget/service combinations can appear in the Desktop, as before. The extension example is offline metadata, not a runnable extension.

Declare every requested capability in `capabilities`, with package IDs in `dependencies`. Use empty arrays if none are required. Declarations do not grant anything. The local operator can inspect the manifest before registering. The existing granted static-service path still requires an exact installed match and separate approval.

New manifests can include `resources: {"maxViewBytes": N}` from 0 to 8192. If the package has a body, its UTF-8 byte length cannot exceed the declared value, in addition to the existing text bounds. This is a static view data budget, not a runtime CPU, memory, storage or network quota. They can include `lifecycle: {"mode": "operator-managed", "autoStart": false}`. This declares the only supported policy; manifests cannot contain hooks or start code. Both declarations may be absent in older v1 manifests. Missing declarations do not create new capabilities or imply automatic execution.

Save the chosen example object as its own JSON file. Validate with `node bin/agent-os-catalog.js DIRECTORY validate MANIFEST.json`. Invalid, incomplete or unsupported manifests are rejected before the existing catalog registration path can write. Validation does not create a store, install code or change authority. For an operator-managed offline preview, `register` records valid metadata; it does not install or start an executable.
