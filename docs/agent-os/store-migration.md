# Upgrading the private Agent OS preview stores

This command covers the Agent OS preview catalog (`catalog.json`, v0 to v1) and manifest validation queue (`tasks.json`, v1 or v2 to v3). It uses their existing validators, local storage and writer lock. The command does not touch the existing Project registry, sessions, Memory, Notes, Desktop layouts, Widgets, credentials or other product data. There is no relational database migration.

Use a local, private operator-owned preview directory. A missing directory counts as an empty preview. With the service and Workers stopped, review a read-only plan:

```sh
node bin/agent-os-catalog.js "$store" migrate
```

The output lists the two fixed files, their old and target versions and an action: `initialize`, `upgrade` or `unchanged`. A missing file has `from: null`. The plan does not create a directory, lock, snapshot or new data. It reads both inputs before describing a plan and rejects malformed, oversized or unsupported records. A saved running validation task is reported as `blockedBy: OS_MIGRATION_ACTIVE` when an upgrade is needed. Use the existing preview Worker recovery procedure before retrying; do not change lease fields manually.

After reviewing the plan, apply it explicitly:

```sh
node bin/agent-os-catalog.js "$store" migrate --apply
node bin/agent-os-catalog.js "$store" migrate
node bin/agent-os-catalog.js "$store" doctor
```

Apply checks both files again under the existing writer lock. It leaves current files byte-for-byte unchanged, including when run again. Before replacing an old snapshot it keeps the exact old bytes in `catalog.json.before-v1` or `tasks.json.before-v3`; keep these private. They use mode `0600` where POSIX modes apply, are not the standard preview backup, and are not a rollback command. A different pre-existing archive is never replaced. Existing `.before-v2` archives are not changed. Original package definitions, task IDs, results, due times and attempt counts are retained. Version 3 adds the effective retry policy; earlier tasks keep their original four-attempt, 500 ms initial exponential schedule. Do not reuse the upgraded store with older binaries. Migration records unknown past history as unknown, rather than fabricating timestamps or attempts.

Each store is published with its existing atomic file-rename convention. Readers accept either complete version. The two stores are independent, so an interruption may commit one before the other. Do not delete snapshots or overwrite files to force matching versions. If an abnormal exit leaves `run.lock`, follow the [existing lock recovery procedure](../contracts/run-lifecycle.md#leftover-project-run-lock): stop all processes using this directory and confirm that no live process owns it before removing only the stale lock. Then run the plan again and apply the remainder. If a snapshot conflict or corruption prevents retry, keep all original files and use a separate scratch copy for recovery. No automatic lock takeover, rollback in place, power-loss guarantee or Windows deployment claim.

The ordinary store readers and existing mutations retain their backward-compatible lazy migration behavior. Use this command before normal writes if you want the exact prior bytes archived. Do not run it on a real installation until the operator has selected the private directory, reviewed the plan, and approved applying it.
