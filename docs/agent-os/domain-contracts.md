# Agent OS domain contracts v1

The JSON Schema definitions in `agent/os/DomainSchemas.js` describe data, independent of the Desktop, Console routes and persistence. The existing `validate(kind, value)` function in `agent/os/Contracts.js` checks objects without coercing or mutating them. Validation does not install a package, resolve a reference, grant permission, start a runtime or write state.

## Records and identity

Every standalone record has `schemaVersion: 1` and its own stable `id`. Version changes add a new versioned contract; they do not silently reinterpret v1. A package also has its own release `version` (`major.minor.patch`). Preserve identifiers through revisions. A reference identifies another record; it does not prove that record exists or is authorized. Package identity is the package ID within its scope. A `system` scope has no `id`; `user` and `project` scopes need their own scoped ID. Declaring a scope does not bind an authenticated identity.

| Validator | Fields beyond `schemaVersion` and `id` | Meaning |
| --- | --- | --- |
| `manifest` | `name`, `version`, `type`, `scope`, `sdkVersion`, `runtime`, `capabilities`, `dependencies`, optional `view`, `resources`, `lifecycle` | [Declarative package definition](package-manifest-v1.md). Types: `application`, `widget`, `extension`, `service`. The embedded runtime only names a declarative entry. |
| `application` | `packageId`, `scope`, `name` | App identity separate from its package and from every shortcut that references it. |
| `shortcut` | `targetKind`, `targetId`, `label` | The shortcut owns its identity and labels. It points to an `application`, `project` or `resource`; removing the shortcut does not remove a target. |
| `workspace` | `scope`, `name` | Named scope for window references, not an access grant. |
| `window` | `applicationId`, `workspaceId`, `mode`, `bounds`, `z` | Window state and references; geometry has nonnegative coordinates and positive dimensions. Modes: `normal`, `minimized`, `maximized`. |
| `permission` | `capability`, `scope` | A named permission declaration. It does not grant access. |
| `grant` | `packageId`, `scope`, `capability`, `decision` | A grant record can say `allow`, `deny` or `approval`. Shape validation does not approve the decision or check whether it applies. |
| `runtime` | `packageId`, `scope`, `sdkVersion`, `kind`, `entry` | Versioned runtime descriptor. V1 permits only `declarative`, SDK v1 and a symbolic entry identifier. Paths, commands and executable kinds are not allowed. This does not replace the embedded format of existing manifests. |
| `lifecycle` | `status` | Current state of one lifecycle identity. |
| `lifecycleTransition` | `lifecycleId`, `from`, `to` | A proposed state change for that identity. Its shape alone does not establish that the change is legal. |

## Lifecycle rules

`transitionLifecycle(snapshot, change)` validates both shapes, then requires the same lifecycle identity and the actual current status as `from`. It returns a new v1 snapshot with the original identity. The original snapshot is not changed. Legal transitions:

| From | To |
| --- | --- |
| `created` | `installed`, `uninstalled` |
| `installed` | `running`, `updating`, `disabled`, `uninstalled` |
| `running` | `suspended`, `installed` |
| `suspended` | `running`, `installed` |
| `updating` | `installed` |
| `disabled` | `installed`, `uninstalled` |
| `uninstalled` | None |

Stop a running or suspended runtime before disabling, updating or uninstalling it. `updating → installed` means the runtime is stopped after update completion or recovery. This model does not implement runtime rollback, effect recovery, authorization, or audit. It is not wired into the metadata catalog: a disabled catalog record can still receive a metadata update without starting or enabling anything. Runtime operations, durable concurrency and audit belong to separate items.

A shape error has `code: OS_INVALID_CONTRACT` and `details: {kind, path, rule}`. The path is a JSON Pointer (or `/` for the whole record), and `rule` names the failing schema keyword. Unsupported validator names fail with `OS_UNKNOWN_CONTRACT`. A transition can also fail with `OS_LIFECYCLE_TARGET`, `OS_LIFECYCLE_STALE` or `OS_LIFECYCLE_TRANSITION`; their details name the affected field and rule. Errors do not include the rejected value. This internal contract adds no public API.

Run `node ci/run-tests.js --only agent-os/domain-contracts` to check every v1 domain shape and the full lifecycle-pair matrix without a server or runtime.
