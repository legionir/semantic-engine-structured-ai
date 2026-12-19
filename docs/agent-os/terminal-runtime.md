# Linux terminal runtime evidence

The Desktop Terminal uses the existing Console administrator shell. An exact project determines the starting folder; it does not confine the shell to that folder. This operator feature is **not** the model's execution sandbox, and it is not an installable App Package. It must stay behind the existing administrator and `CONSOLE_TERMINAL_ENABLED` checks.

The existing browser fixture tests the Desktop launcher, minimize/close detach, replay, concurrent project views and the Console handoff with a fake PTY. The separate manual `ci/agent-os-terminal-smoke.js` test verifies the real Linux backend behind those same routes, without a browser or changes to that backend. Neither replaces the other.

## Terminal lifecycle audit

In the existing administrator **Logs** view, select the `audit` source. `console_terminal_open` reports `accepted` when the existing adapter created a session record, `refused` when it reached the live session cap, or `failed` if the adapter threw. `console_terminal_stop` reports `requested` for an accepted stop of a live session, `cleared` when the request only removed a retained, already exited entry, or `failed` for an adapter failure. These are actions at the Console boundary, not confirmation the shell started or exited. The existing session/exit view remains the place to check liveness.

Records contain the operation, outcome, redacted project ID (or null for the default workspace) and the credential class (`Console admin credential` or `Console password session`), not a person's verified identity. They omit terminal IDs, PIDs, file paths, keystrokes, output, shell settings, and credential values. The record uses the resolved server project, not an unverified path or caller-supplied project on stop. Signed-out, scoped, disabled, invalid and unresolved requests do not reach this lifecycle audit; stream attachment, input, sizing and passive exit are not new audits. The existing admin operational logs are separate. Audit is best-effort, uses the existing log retention, and is not a transactional or tamper-evident log. An audit failure does not grant access or change the existing terminal lifecycle.

The [live route fixture](../../test/agent-os/terminal-audit.test.js) uses a fake PTY to check outcomes, both credential classes, exact project binding, redaction including a synthetic adapter error, and denied access to Logs, without running a shell.


## What passed

On Ubuntu 22.04.5 LTS x86-64, Node 22.24.0, npm 10.9.9 and Bash 5.1.16, the fixture passed in both `pty` (locked `node-pty` 1.1.0, built from its package's source against the runner's local matching Node headers without network access) and `script` (util-linux 2.37.2) modes. The first real-mode measurements used `69ee1860912112449937e13f2221b59cc8fa30fc`; every emitted report carries its own checked commit and mode. There is no automatic fallback inside a measurement.

In each run the fixture:

- Uses only a local loopback Console, a scratch home, generated synthetic credentials and two throwaway projects with spaces and non-ASCII paths. No real Console, external model, file tree or credential is queried. It checks signed-out and project-token denial before opening any real shell.
- Uses fixed harmless shell input to verify the actual working directory, initial tty size and omitted fixture credential, in both concurrent shells. It checks the shared session limit and measures the **kernel** PTY size after resize, not just response fields.
- Opens SSE, detaches without ending the first shell, reattaches and sees the earlier output replayed. The second shell still accepts input. A normal exit returns its actual code; explicit Stop and Core shutdown end the remaining owned fixture shells.

This does not prove Windows or macOS lifecycle behavior, pipe fallback, terminal process isolation, service-manager restart, an app sandbox, launch from an installable Package, or limits on programs an administrator deliberately runs inside a shell. Do not use it to advertise those capabilities.

## Repeat on a disposable Linux checkout

Use a trusted Linux x86-64 runner with Node 22, the matching headers and standard build tools; use only the repository's locked dependencies. Do not run against a production Console or data home. The fixture refuses an unexpected SHA, dirty tree, mode substitution or a network namespace with non-loopback interfaces. Run the two modes in separate processes; a missing native build is a blocker, not grounds to report the `script` run as `pty`.

```sh
npm ci --ignore-scripts --offline --no-audit --no-fund
sha=$(git rev-parse HEAD)
bash ci/test-network.sh node ci/agent-os-terminal-smoke.js "$sha" script
# With the locked node-pty addon already built against this Node version:
bash ci/test-network.sh node ci/agent-os-terminal-smoke.js "$sha" pty
```

The first command needs a populated package cache. On the measured runner the pinned addon was built with the npm-bundled `node-gyp` pointed at the preinstalled local Node headers, in the same loopback-only namespace. Use the installed `node-gyp` and local headers appropriate to your runner, not an unreviewed package or downloaded alternate binary. Retain the two JSON reports separately; no report is printed when a check fails.

The audited private extraction and offline global-prefix checks also run the real `script` mode when the test runtime is Node 22. They pass the audited runtime tree explicitly, and the fixture loads the Core and server from that tree with no checkout fallback. Those checks require the host's existing util-linux `script` and run in the loopback-only namespace with disposable projects. They do not test a packaged `node-pty` binary, which still needs its separately verified native build, nor a Windows terminal, service installation or App sandbox. Other Node versions can complete the package gate without claiming this Node 22 terminal result.

## Native Windows 11 ConPTY fixture, pending guest run

This is separate from the Linux runs, fake-PTY Chrome run, Windows portable process fixture, and native SCM Worker rehearsal. It uses the existing admin Terminal server routes in a scratch local NTFS workspace, real Windows ConPTY and the locked `node-pty` 1.1.0 native prebuild. The fixture pins and reports both x64 ConPTY binary digests from that lockfile artifact. It refuses fallback binaries, WinPTY, pipes, WSL, Windows Server, another architecture or a different SHA. A fixture wrapper supplies the fixed Windows PowerShell path and disables profiles; this does not change or validate the normal production shell selection. It does not set up a service or modify host security.

Run together on the approved disposable **Windows 11 x64 client** guest as its dedicated unprivileged test user. Use the clean reviewed source, local NTFS, exact Node 22 and npm from its reviewed install. Do not use a production Console, shell profile, real credentials, mapped/shared folder, or user workspace. Keep egress to the public registry only during the locked dependency install. Include native optional dependencies this time, with scripts disabled; no rebuild or downloaded substitute is allowed in this run. Disconnect external networking on the guest afterward, keeping localhost. Then pass the explicit attestation flag; it is not a firewall test.

```powershell
$expected = '<full candidate SHA>'
if ((git rev-parse HEAD).Trim() -cne $expected) { throw 'Wrong checkout' }
npm.cmd ci --registry=https://registry.npmjs.org/ --omit=dev --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw 'Locked install failed' }
# After disconnecting external networking for this disposable guest only:
$report = Join-Path $env:TEMP 'agent-os-windows-conpty.json'
node ci/agent-os-windows-terminal-smoke.js $expected --guest-egress-disconnected | Tee-Object -FilePath $report
if ($LASTEXITCODE) { throw 'Native ConPTY fixture did not pass' }
```

The test sends only fixed harmless input to its own shells. It checks two concurrent Unicode project directories from inside the actual consoles, initial and resized console dimensions, omitted synthetic credential, exact scoped listing and capacity, SSE attach/detach/replay, ordinary exit code, explicit Stop and Core close. It retains a redacted report without command, output, path, or credential values. A local Linux test checks the argument and proof parser only, not ConPTY behavior. A missing addon, target failure or absent report leaves this row pending. Keep this result separate from the portable Worker, clean prefix, service-manager, application isolation and release checks. The tested operator Terminal is not a sandbox or an installable package.
