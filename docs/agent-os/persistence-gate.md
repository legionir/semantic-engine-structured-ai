# QA-003: persistence gate for the shipped preview

All checks use disposable private directories, synthetic data, and isolated child processes. No user stores, actual provider credentials or service deployment are needed. The preview uses separate versioned files, not a relational database.

| Persistent surface | What has to pass | Local fixture |
| --- | --- | --- |
| Catalog and validation migrations | Dry-run is read-only. Empty catalog/queue initialize; catalog v0 and queue v1/v2 upgrade to catalog v1 and queue v3 while preserving the original bytes in versioned archives. Reapplying does not change bytes. An interrupted migration can resume the remaining file only after recognizing a stale writer lock. | [Store migration cases](../../test/agent-os/store-migration.test.js), [migration runbook](store-migration.md) |
| Catalog registry and audit | An ordinary catalog update interrupted immediately before or after atomic publication retains one whole snapshot. Active and previous versions, plus the audit, agree. A repeated successful update adds no duplicate event. The Core restart reads the same registered card. | [Recovery fixtures](../../test/agent-os/persistence-recovery.test.js), [catalog tests](../../test/agent-os/catalog.test.js), [headless restart](../../test/agent-os/headless.test.js) |
| Manifest queue | Independent processes persist claims and attempts, enforce writer locks, and re-open completed jobs. A real controller killed after claim or after the validation checkpoint is recovered by a fresh Worker. An expired unproven attempt retries or fails with the recorded reason; existing proof finalizes without a repeat. New proof binds both Task and Attempt IDs. Interruption on both sides of the queue rename preserves a complete snapshot. | [Queue tests](../../test/agent-os/task-store.test.js), [Worker process cuts](../../test/agent-os/worker-lifecycle.test.js), [headless restart](../../test/agent-os/headless.test.js) |
| Operator Notes | A real Core process writes a revision and normalizes line endings. A fresh Core reads the exact version, text and timestamp. The two interruption boundaries retain the old or new revision; a stale retry cannot duplicate the update. | [Headless restart](../../test/agent-os/headless.test.js), [Notes API](../../test/agent-os/notes-api.test.js), [recovery fixtures](../../test/agent-os/persistence-recovery.test.js) |
| Private owner Desktop | Saved layout survives Core restart and is available only after a new qualifying password session. Interrupted writes keep whole layout and preference state; an old revision cannot overwrite a committed write. | [Owner Desktop API](../../test/agent-os/owner-desktop-api.test.js), [recovery fixtures](../../test/agent-os/persistence-recovery.test.js) |
| Private preview export/restore | An export stopped before final publication has no backup at the requested path. A restore stopped after publishing the catalog but before publishing the queue has a marker and is refused by all three readers. A retry creates a different private directory, checks checksum, restores all three stores, and leaves the original untouched. | [Recovery fixtures](../../test/agent-os/persistence-recovery.test.js), [backup and restore procedure](README.md#preview-backup-and-restore) |
| Existing Core data touched by the preview | A throwaway project survives real Core restart with its persisted approval decision and independently validated, reviewed manifest task. Interrupted Console sessions retain the baseline guarded resume, and registered project configuration reads do not rewrite Global. The preview export does not back up these stores. | [Headless restart](../../test/agent-os/headless.test.js), [interrupted resume](../../test/web/interrupted-resume.test.js), [configuration matrix](../../test/agent-os/scoped-configuration.test.js) |

Run on the exact candidate:

```sh
bash ci/test-network.sh node ci/run-tests.js --group contracts
bash ci/test-network.sh node ci/run-tests.js --group persistence
bash ci/test-network.sh node ci/run-tests.js --only interrupted-resume.test.js
```

In the fault fixtures the only other writer has been forcibly stopped and reaped before the test removes its stale lock. On a real installation, follow the [existing lock runbook](../contracts/run-lifecycle.md#leftover-project-run-lock) and verify every writer has stopped. Inspect the saved revision before resubmitting a write whose response was lost. Never remove an unfinished restore marker to make a partial directory usable.

These fixtures establish process interruption and reopen behavior on the tested local filesystem. They do not establish host power-loss durability, cross-host coordination, a Windows deployment, a single transaction across the files, or complete product backup/recovery. The owner layout has a separate data-home backup procedure. The production Supervisor is not using the manifest queue.
