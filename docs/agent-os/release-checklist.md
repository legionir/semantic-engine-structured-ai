# Agent OS preview: staging and rollback checklist

This checklist is for an operator who has separately approved a staging run. It does not authorize a push, deployment, service install, package publish, or production migration. The existing Console stays the product entry point; the Agent OS Desktop and isolated validation queue are optional. Do not use real project data, real credentials, or production stores in validation fixtures.

## Verify the exact candidate

1. Record the base and candidate commits. For a Git bundle, verify its SHA-256, verify the bundle in a checkout with that base, then import the candidate under a fresh branch name. Confirm `git rev-parse HEAD` equals the recorded candidate. `git diff --check BASE..HEAD` must pass and the checkout must be clean.
2. Run `npm run check`, `npm run build` and `npm run lint` on the exact candidate. Run the contract and CI groups, and the Linux/Windows, Node and browser jobs defined by the existing workflow. Linux local checks can use `bash ci/test-network.sh node ci/run-tests.js --group contracts` and corresponding group names. Run `node ci/visual/agent-os-spot.js` with Chrome and the optional `puppeteer-core` on a loopback-only fixture. Missing runners, skipped browser jobs, and historical base results are not passes for this commit.
3. Check unauthenticated, project-scoped, and admin sessions with throwaway credentials. Verify only the named project appears to scoped sessions, administrative cards/Notes and Core settings do not, and built-in previews do not write files, start the terminal, or grant an app capability. Confirm both the existing Home and Console still open.
4. Run `node bin/agent-os-catalog.js DIRECTORY doctor` against a fresh private fixture directory. Add a fixture card and benign validation jobs, including one held for review. Record whether restart preserves state. Back up while the queue is idle. Restore under a different private parent and compare read-only inventory, queue and Notes. The restore command must reject a marked partial restore. See [backup and restore](README.md#preview-backup-and-restore) for precise scope.
5. Record the actual runner, Node version, commit, status, skipped jobs and failing tests. Treat local-only resource numbers as observations, not target VPS release limits. Do not enable the executable-app or production Supervisor milestones on the basis of this preview.

## Stage and revert the preview

- Use a separate private preview store. Keep an export of that store and keep existing Console settings and project stores on their current backup path. A preview export does not contain projects, secrets or the existing Console's settings.
- For the optional Linux local validation service, verify the unit syntax and the operator-owned private directory and identity first. The validation service must not have the Core credential environment file. Syntax verification does not prove a service-manager install, reboot or network isolation at runtime.
- To remove optional app data from the Desktop, turn off `AGENT_OS_ENABLE_NOTES` and unset `AGENT_OS_DECLARATIVE_CATALOG` in the service's managed configuration, then use the normal maintenance/restart process. Stop the optional validation service if one was separately installed. The Desktop shell remains available in a build that includes it.
- To remove the preview code itself, switch back to the previously verified build using the existing deployment process. Keep preview data intact and separate; do not point an older runtime at a newer store. If recovery is required, restore to a new private directory, confirm the snapshot before repointing anything, and keep the original until the operator verifies the result.

Before deciding whether a preview build can progress, apply the [defensive security and packaging checklist](security-checklist.md).
