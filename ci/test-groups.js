"use strict";

/*
|--------------------------------------------------------------------------
| Test groups (plan T2)
|--------------------------------------------------------------------------
|
| The one list of test files. Every *.test.js under test/ is in exactly one
| group (test/ci/test-groups.test.js checks it). `npm test` runs every
| group not marked integration, in this order; `npm run test:<group>`
| runs one group. Integration groups run in their own CI jobs (the P0
| matrix, the sandbox job), because they need a real sandbox or a matrix.
|
|   node ci/run-tests.js                 every non-integration group
|   node ci/run-tests.js --group web     one group
|--------------------------------------------------------------------------
*/

const GROUPS = [
    {
        name: "contracts",
        description: "wire contracts and fixtures",
        files: [
            "test/helpers/normalize.test.js",
            "test/agent-os/catalog.test.js",
            "test/agent-os/guarded-catalog-update.test.js",
            "test/agent-os/domain-contracts.test.js",
            "test/agent-os/app-owned-read-policy.test.js",
            "test/agent-os/installation-restore-plan.test.js",
            "test/agent-os/store-migration.test.js",
            "test/agent-os/task-store.test.js",
            "test/agent-os/task-report.test.js",
            "test/agent-os/worker-lifecycle.test.js",
            "test/agent-os/worker-observation.test.js",
            "test/agent-os/worker-kernel-limits.test.js",
            "test/agent-os/worker-parallelism.test.js",
            "test/agent-os/resource-evidence.test.js",
            "test/agent-os/cards-api.test.js",
            "test/agent-os/desktop-sdk.test.js",
            "test/agent-os/junit-summary.test.js",
            "test/agent-os/openapi-summary.test.js",
            "test/agent-os/ctags-summary.test.js",
            "test/agent-os/sqlite-tables-summary.test.js",
            "test/agent-os/widget-migration-plan.test.js",
            "test/agent-os/project-storage.test.js",
            "test/agent-os/project-delete.test.js",
            "test/agent-os/portable-package.test.js",
            "test/agent-os/sealed-portable-package.test.js",
            "test/agent-os/creator-portability.test.js",
            "test/agent-os/creator-installed-backup.test.js",
            "test/agent-os/global-prefix-lock.test.js",
            "test/agent-os/windows-prefix-contract.test.js",
            "test/agent-os/foreground-cli-contract.test.js",
            "test/agent-os/systemd-worker-evidence.test.js",
            "test/agent-os/project-settings-backup.test.js",
            "test/agent-os/owner-state-backup.test.js",
            "test/agent-os/recorded-git-changes.test.js",
            "test/agent-os/headless.test.js",
            "test/agent-os/notes-api.test.js",
            "test/agent-os/memory-api.test.js",
            "test/agent-os/project-configuration-api.test.js",
            "test/agent-os/system-api.test.js",
            "test/agent-os/core-resources.test.js",
            "test/agent-os/jobs-api.test.js",
            "test/agent-os/project-summary-api.test.js",
            "test/agent-os/validation-api.test.js",
            "test/agent-os/owner-desktop-api.test.js",
            "test/agent-os/admission-observation.test.js",
            "test/agent-os/isolated-dispatch.test.js",
            "test/agent-os/project-validation-admission.test.js",
            "test/agent-os/documentation.test.js",
            "test/agent-os/http-contract.test.js",
            "test/agent-os/project-mirror-drain.test.js",
            "test/agent-os/scoped-configuration.test.js",
            "test/agent-os/persistence-recovery.test.js",
            "test/agent-os/reviewed-restore.test.js",
            "test/agent-os/security-gate.test.js",
            "test/agent-os/terminal-audit.test.js",
            "test/contracts/actions.contract.test.js",
            "test/contracts/events.contract.test.js",
            "test/contracts/commands.contract.test.js",
            "test/contracts/prompt.contract.test.js",
            "test/contracts/tool.contract.test.js",
            "test/contracts/api.contract.test.js",
            "test/contracts/persistence.contract.test.js",
            "test/contracts/discussion.contract.test.js",
            "test/contracts/strict-delegation-schema.test.js",
            "test/contracts/rollout.contract.test.js"
        ]
    },
    {
        name: "policy",
        description: "policy engine",
        files: [
            "test/policy/policy.test.js",
            "test/policy/schedule.test.js"
        ]
    },
    {
        name: "events",
        description: "event bus and types",
        files: [
            "test/events/events.test.js"
        ]
    },
    {
        name: "projects",
        description: "projects, trust and the registry",
        files: [
            "test/projects/projects.test.js",
            "test/projects/markdown-agents.test.js",
            "test/projects/layout.test.js",
            "test/projects/project-api.test.js",
            "test/projects/workspace-trust.test.js",
            "test/projects/project-run.test.js",
            "test/projects/project-continue.test.js"
        ]
    },
    {
        name: "runs",
        description: "run manager, queue and concurrency",
        files: [
            "test/runs/run-context.test.js",
            "test/runs/run-terminal.test.js",
            "test/runs/queued-cancel.test.js",
            "test/runs/queued-event.test.js",
            "test/runs/concurrency.test.js",
            "test/runs/run-scope.test.js",
            "test/runs/delegation-projects.test.js",
            "test/runs/sub-agent-scope.test.js"
        ]
    },
    {
        name: "tools",
        description: "tool runtime and tools",
        files: [
            "test/tools/project-tools.test.js",
            "test/tools/tool-runtime.test.js",
            "test/tools/process-reliability.test.js",
            "test/tools/tools.test.js",
            "test/tools/git-init.test.js",
            "test/tools/test-report.test.js",
            "test/tools/fs-list-missing.test.js",
            "test/tools/fs-read-stat-missing.test.js"
        ]
    },
    {
        name: "p1",
        description: "portability and sandbox (no root needed)",
        files: [
            "test/p1/p11.test.js",
            "test/p1/p12.test.js",
            "test/p1/p13.test.js",
            "test/p1/p14.test.js",
            "test/p1/p15.test.js",
            "test/p1/p16.test.js"
        ]
    },
    {
        name: "providers",
        description: "model providers and proxy",
        files: [
            "test/providers/proxy.test.js",
            "test/providers/rate-limiter.test.js",
            "test/providers/compatibility.test.js",
            "test/providers/tool-protocol.test.js",
            "test/providers/runtime-envelope.test.js",
            "test/providers/streaming.test.js",
            "test/providers/bounded-streams.test.js",
            "test/providers/model-catalog.test.js",
            "test/providers/provider-catalog.test.js",
            "test/providers/provider-tuning.test.js",
            "test/providers/bare-model-migration.test.js",
            "test/providers/ollama-context.test.js",
            "test/providers/model-catalog-refresh.test.js",
            "test/providers/provider-resolution.test.js"
        ]
    },
    {
        name: "p3",
        description: "agent quality",
        files: [
            "test/p3/agent-quality.test.js"
        ]
    },
    {
        name: "prompt",
        description: "prompt builders",
        files: [
            "test/prompt/builder.test.js",
            "test/prompt/stable-prefix.test.js",
            "test/prompt/lite-profile.test.js",
            "test/prompt/lite-profile-security.test.js",
            "test/prompt/agent-context.test.js"
        ]
    },
    {
        name: "application",
        description: "application facade",
        files: [
            "test/application/application.test.js"
        ]
    },
    {
        name: "actions",
        description: "action parser",
        files: [
            "test/actions/parser.test.js",
            "test/actions/shapes.test.js",
            "test/actions/required-arguments.test.js",
            "test/actions/empty-answer.test.js",
            "test/actions/delegation-error-text.test.js"
        ]
    },
    {
        name: "runtime",
        description: "runtime core",
        files: [
            "test/runtime/engine.test.js",
            "test/runtime/log-store.test.js",
            "test/runtime/swallowed-errors.test.js",
            "test/runtime/image-channel.test.js",
            "test/runtime/runtime.test.js",
            "test/runtime/token-budget.test.js",
            "test/runtime/request-usage.test.js",
            "test/runtime/runtime-role.test.js",
            "test/runtime/main-write-notice.test.js",
            "test/runtime/diagnostics.test.js",
            "test/runtime/plan-only-intent.test.js",
            "test/runtime/rt-findings.test.js",
            "test/runtime/delegation-plan-guard.test.js",
            "test/runtime/write-guidance.test.js",
            "test/runtime/run-budget-extension.test.js",
            "test/runtime/remediation-invariants.test.js",
            "test/runtime/process-recovery.test.js",
            "test/runtime/run-budget-default.test.js",
            "test/runtime/sandbox-health.test.js",
            "test/runtime/snapshot-git-init.test.js"
        ]
    },
    {
        name: "skills",
        description: "skills",
        files: [
            "test/skills/skills.test.js"
        ]
    },
    {
        name: "context",
        description: "context and archive",
        files: [
            "test/context/context.test.js",
            "test/context/archive.test.js",
            "test/context/memory-facts.test.js",
            "test/context/memory-fold.test.js"
        ]
    },
    {
        name: "hooks",
        description: "hooks",
        files: [
            "test/hooks/legacy.test.js",
            "test/hooks/hooks.test.js",
            "test/hooks/hooks-stop-lifecycle.test.js",
            "test/hooks/project-scope.test.js"
        ]
    },
    {
        name: "persistence",
        description: "stores on disk",
        files: [
            "test/persistence/journal.test.js",
            "test/persistence/eventstore.test.js",
            "test/persistence/audit-replay.test.js",
            "test/persistence/project-stores.test.js",
            "test/persistence/repositories.test.js",
            "test/persistence/atomic-saves.test.js",
            "test/persistence/concurrent-saves.test.js",
            "test/persistence/widget-seed.test.js",
            "test/persistence/run-lock.test.js",
            "test/persistence/retention.test.js",
            "test/persistence/session-size.test.js",
            "test/persistence/append-path.test.js",
            "test/persistence/settings-overrides.test.js",
            "test/persistence/usage-conversation.test.js"
        ]
    },
    {
        name: "mcp",
        description: "MCP client and server",
        files: [
            "test/mcp/mcp.test.js",
            "test/mcp/layer.test.js",
            "test/mcp/project-scope.test.js",
            "test/mcp/platform.test.js",
            "test/mcp/completion.test.js",
            "test/mcp/trust-tie.test.js",
            "test/mcp/offline-transport-contracts.test.js"
        ]
    },
    {
        name: "e2e",
        description: "end-to-end CLI and interactive",
        files: [
            "test/e2e/e2e.test.js",
            "test/e2e/cli.test.js",
            "test/e2e/interactive.test.js"
        ]
    },
    {
        name: "cli",
        description: "CLI modules",
        files: [
            "test/cli/modules.test.js",
            "test/cli/workflows.test.js"
        ]
    },
    {
        name: "ui",
        description: "console UI (DOM harness)",
        files: [
            "test/ui/appearance.test.js",
            "test/ui/settings-hub.test.js",
            "test/ui/backoff.test.js",
            "test/ui/cron-text.test.js",
            "test/ui/formatters.test.js",
            "test/ui/timezone.test.js",
            "test/ui/gallery.test.js",
            "test/ui/no-native-dialogs.test.js",
            "test/ui/modal-usage.test.js",
            "test/ui/logs-view.test.js",
            "test/ui/list-window.test.js",
            "test/ui/mcp-env.test.js",
            "test/ui/task-templates.test.js",
            "test/ui/segment-scroll.test.js",
            "test/ui/tokens.test.js",
            "test/ui/ui.test.js",
            "test/ui/reactive.test.js",
            "test/ui/modules.test.js",
            "test/ui/components.test.js",
            "test/ui/feedback-components.test.js",
            "test/ui/conversation-sheet.test.js",
            "test/ui/home.test.js",
            "test/ui/home-review.test.js",
            "test/ui/home-dashboard.test.js",
            "test/ui/home-chat-stop.test.js",
            "test/ui/home-chat-error-dismiss.test.js",
            "test/ui/chat-model.test.js",
            "test/browser/chat-scroll.test.js",
            "test/browser/home-chat-layout.test.js",
            "test/browser/theme-switch.test.js",
            "test/browser/keyboard-motion.test.js"
        ]
    },
    {
        name: "discussion",
        description: "discussion mode",
        files: [
            "test/discussion/discussion.test.js",
            "test/discussion/project-discussion.test.js"
        ]
    },
    {
        name: "web",
        description: "web server and routes",
        files: [
            "test/web/web.test.js",
            "test/web/routes.test.js",
            "test/web/agents-api.test.js",
            "test/web/static-cache.test.js",
            "test/web/audit-io.test.js",
            "test/web/audit-turns.test.js",
            "test/web/console-load.test.js",
            "test/web/reconnect.test.js",
            "test/web/project-concurrency.test.js",
            "test/web/project-conversations.test.js",
            "test/web/conversation-edit.test.js",
            "test/web/stop-button.test.js",
            "test/web/interrupted-resume.test.js",
            "test/web/server-readiness.test.js",
            "test/web/console-navigation.test.js",
            "test/web/mcp-routes.test.js",
            "test/web/mcp-completion-routes.test.js",
            "test/web/home-routes.test.js",
            "test/web/provider-enabled.test.js",
            "test/web/schedule-routes.test.js",
            "test/web/update.test.js",
            "test/web/walkthrough.test.js",
            "test/web/rewind-files.test.js",
            "test/web/preview.test.js",
            "test/web/console-routes.test.js",
            "test/web/operator-units.test.js",
            "test/web/file-transfer.test.js",
            "test/web/defensive-boundaries.test.js",
            "test/web/operator-routes.test.js",
            "test/web/base-path.test.js"
        ]
    },
    {
        name: "mvp",
        description: "MVP acceptance",
        files: [
            "test/mvp/mvp.test.js"
        ]
    },
    {
        name: "security",
        description: "security regressions",
        files: [
            "test/security/safe-git.test.js",
            "test/security/policy-paths.test.js",
            "test/security/sandbox-mounts.test.js",
            "test/security/mcp-integrity.test.js",
            "test/security/auth-hardening.test.js",
            "test/security/default-data-root.test.js",
            "test/security/upload-tmp.test.js",
            "test/security/fetch-timeouts.test.js"
        ]
    },
    {
        name: "install",
        description: "install and doctor",
        files: [
            "test/install/install.test.js",
            "test/install/env-file.test.js",
            "test/install/doctor-models.test.js"
        ]
    },
    {
        name: "ci",
        description: "the test runner, its groups and the CI checks",
        files: [
            "test/ci/test-groups.test.js",
            "test/ci/workflows.test.js",
            "test/ci/fixed-waits.test.js",
            "test/ci/file-size.test.js",
            "test/ci/architecture.test.js",
            "test/ci/contrast-check.test.js",
            "test/ci/route-gates.test.js",
            "test/ci/agent-os-pack-review.test.js"
        ]
    },
    {
        name: "p0",
        description: "P0 regressions (run per OS and Node version by p0-regression.yml)",
        integration: true,
        files: [
            "test/p0/p01.test.js",
            "test/p0/p02.test.js",
            "test/p0/p02ttl.test.js",
            "test/p0/p03.test.js",
            "test/p0/p04.test.js",
            "test/p0/p04matrix.test.js",
            "test/p0/p05.test.js",
            "test/p0/p05data.test.js",
            "test/p0/p06.test.js",
            "test/p0/p07.test.js",
            "test/p0/p08.test.js",
            "test/p0/p0review.test.js"
        ]
    },
    {
        name: "sandbox",
        description: "real OS sandbox (bwrap; p1-sandbox-integration.yml)",
        integration: true,
        files: [
            "test/p1/p12.integration.test.js"
        ]
    }
];
function byName(name) {
    const group = GROUPS.find(entry => entry.name === name);
    if (!group) {
        throw new Error(`unknown test group "${name}"; known: ${GROUPS.map(entry => entry.name).join(", ")}`);
    }

    return group;
}

/* [{ file, args }] for one group, or for every non-integration group */
function entries(name = null) {

    const groups = name ? [byName(name)] : GROUPS.filter(group => !group.integration);

    return groups.flatMap(group => group.files.map(file => ({ file, args: [], group: group.name })));
}

/* the package.json scripts these groups imply */
function scripts() {

    const result = { test: "node ci/run-tests.js" };

    for (const group of GROUPS) {
        result[`test:${group.name}`] = `node ci/run-tests.js --group ${group.name}`;
    }

    return result;
}

module.exports = { GROUPS, byName, entries, scripts };
