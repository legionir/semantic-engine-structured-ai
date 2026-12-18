# Build and check your first static Agent OS card

Use a disposable Linux checkout or extracted private preview with Node and its checked runtime dependencies. This exercise starts from a blank local catalog. It does not publish an app, install executable code, start a host service, or grant access. Do not reuse any live Agent OS catalog, workspace, credentials or production data. The [release checklist](release-checklist.md#verify-the-exact-candidate) covers the separate local package check.

## 1. Write the manifest

From the preview directory containing `bin/agent-os-catalog.js`, make a private fixture directory:

```sh
umask 077
fixture=$(mktemp -d)
catalog="$fixture/catalog"
manifest="$fixture/first-card.json"
mkdir "$catalog"
```

Create the file named by `$manifest` with exactly this JSON. It defines one system-scope card with literal text, no capabilities and no dependencies. The runtime entry selects the built-in text renderer; it is not a command or a file path. See [manifest v1](package-manifest-v1.md) for version, scope and format rules.

```json
{
  "schemaVersion": 1,
  "id": "sample.first-static-card",
  "name": "First Static Card",
  "version": "1.0.0",
  "type": "application",
  "scope": { "kind": "system" },
  "sdkVersion": 1,
  "runtime": { "kind": "declarative", "entry": "text-card" },
  "view": { "kind": "text-card", "body": "This card was built from a blank manifest and displays text only." },
  "resources": { "maxViewBytes": 256 },
  "lifecycle": { "mode": "operator-managed", "autoStart": false },
  "capabilities": [],
  "dependencies": []
}
```

## 2. Validate and review it

```sh
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" validate "$manifest"
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" queue-validation "$manifest" --hold-for-review true --request-id first-static-card-v1
```

`validate` should report `valid: true` without creating catalog or queue data. A malformed or incompatible manifest must be fixed and reviewed locally rather than forced into the catalog. `queue-validation` returns a `taskId`. Copy that exact ID to `task_id` for the commands below. The fixed request ID is for this one exercise in its fresh directory. A repeat with the same data returns the same task; a different request using the same key is refused.

```sh
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" report "$task_id"
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" work-once
```

In the empty fixture queue, `report` should show `review-required` with no attempt, and `work-once` should return `null`. Confirm the ID is yours and inspect the manifest before making a separate decision. The following commands approve only this queued schema-validation task. They do not approve package execution, grant a capability, or register the card.

```sh
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" approve-review "$task_id"
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" work-once
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" report "$task_id"
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" trace "$task_id"
```

Check `complete`, `manifest-valid`, and the same completed attempt ID in `report` and `trace`. Do not interpret a queued, failed or historical result without proof as a new successful validation. See [Worker report and attempt fields](worker-report.md).

## 3. Register it in the local preview

```sh
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" register "$manifest"
AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" registry --q sample.first-static-card --scope system
```

Look for `registered`, version `1.0.0`, and `installed` in the private registry. Here, installed means a static metadata entry; no code runs or starts automatically. Registration is a separate operator action. The Worker does not register a package, and `register` itself does not require a previous queue report. In an isolated loopback preview already configured with this exact `AGENT_OS_DECLARATIVE_CATALOG`, sign in as its administrator, open **Desktop preview**, and select **First Static Card**. It shows the exact manifest text. A scoped project credential cannot list the private operator cards. If it does not appear, check the catalog configuration and preview access, rather than granting new permissions.

The fixture never needs a real provider. Keep this tutorial's catalog separate from any installation you use. When finished, close its preview and remove only your disposable fixture directory according to your local procedure.

## Observe, stop or recover the local Worker

On the same private test catalog, you can run `AGENT_ENV_FILE=none node bin/agent-os-catalog.js "$catalog" worker` in a separate terminal instead of using `work-once`. Use one method at a time for this walkthrough. The foreground daemon prints `ready` and each outcome's exact task and attempt IDs. Use `doctor` for store diagnostics, `report` for the task stage, and `trace` to match the actual attempt; the daemon's last check is not a liveness signal. The browser's Worker view is read-only.

Stop the foreground daemon with Ctrl+C and wait for its `stopped` report. A clean stop admits no new claims and lets already claimed attempts finish. After an unexpected interruption, keep the same private store and inspect the task first. A current lease prevents another claim. Once it expires, the same queue can finalize already stored valid proof, or retry work without proof subject to the existing backoff and attempt limit. Do not create a second task just because a result line is missing. If a process left a writer lock, follow the [existing lock runbook](../contracts/run-lifecycle.md#leftover-project-run-lock) and verify all sharing processes have stopped first. Do not reset an active lease or remove a live lock. If the task has used up its retry budget, inspect and repair the underlying issue before deliberately submitting new work. See the [queue runbook](README.md#catalog-and-one-shot-worker) and [persistence gate](persistence-gate.md).

The private archive fixture reads the JSON example as data, runs the actual packaged operator commands on temporary stores, checks that held work stays blocked, and checks the exact registered card across two real loopback Core starts. It is not a global or Windows install, issuer/creator onboarding, or a production Worker deployment.
