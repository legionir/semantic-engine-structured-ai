# Linux terminal runtime evidence

The Desktop Terminal uses the existing Console administrator shell. An exact project determines the starting folder; it does not confine the shell to that folder. This operator feature is **not** the model's execution sandbox, and it is not an installable App Package. It must stay behind the existing administrator and `CONSOLE_TERMINAL_ENABLED` checks.

The existing browser fixture tests the Desktop launcher, minimize/close detach, replay, concurrent project views and the Console handoff with a fake PTY. The separate manual `ci/agent-os-terminal-smoke.js` test verifies the real Linux backend behind those same routes, without a browser or changes to that backend. Neither replaces the other.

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
