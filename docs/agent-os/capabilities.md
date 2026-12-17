# Package capability policy v1

[CapabilityCatalog.js](../../agent/os/CapabilityCatalog.js) is the backend vocabulary for the declarative package broker. Registration records a declaration, not a permission. Unknown names have no broker implementation and are denied. The only supported capability is:

| Name | Scope | Risk | Effect | Policy |
| --- | --- | --- | --- | --- |
| `os.service.text.read` | System consumer and system provider | Low: bounded installed static text, not files, secrets, network, tools or executable code | Supply the installed provider's text to the exact declared `service-card` | Default deny. Only the local operator can grant the exact installed pair. |

[CapabilityService.js](../../agent/os/CapabilityService.js) evaluates the requested capability against validated installed rows. `deny` is final for an unsupported request, disabled consumer or absent, disabled or wrong-scope provider. `approval` means a valid installed pair still needs an exact grant; no text or permission is returned. `allow` requires the stored provider ID and hashes of both active manifests to match. Disabling, updating, removing or rolling back either party invalidates its old grant. The read policy does not accept inputs from Project or Session settings. The existing locked security settings and Agent tool approval policy remain separate and unchanged. This is not a general Agent tool or package execution broker.

## Check or change a grant

Use the existing local operator account and its private catalog directory. `check-service MANIFEST.json` locks the snapshot, evaluates the exact installed consumer, records the decision atomically in that snapshot and returns `{policyVersion, capability, decision, reason}`. It includes no body or manifest hashes and does not create a grant. An altered proposed manifest at an installed key yields a `manifest-mismatch` denial for the installed version, without persisting the proposed data. An uninstalled identity or malformed input produces an error and no record. Use `registry --scope system --q PACKAGE_ID` to see recent checks. A check is deliberately audited each time; do not poll this command. The catalogue has a bounded snapshot and refuses additional writes when full.

`grant-service` and `revoke-service` are separate explicit local actions. Both retain their previous exact-manifest checks, atomic grant audit and no-op behavior. Neither a diagnostic check nor a browser request can approve a grant.

The existing admin-only card search and private owner Desktop restore apply the same policy before supplying text. They are read-only, return no body for an ungranted card and don't append audit rows on browsing. `check-service` is the audited decision interface for this preview; this branch does not record every display decision or integrate package requests with the Agent approval workflow. New decision records are validated on load. Older builds that do not recognize the record refuse the snapshot; keep the matching build or a pre-upgrade backup for downgrade instead of removing audit records.
