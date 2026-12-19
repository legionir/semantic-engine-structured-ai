# Windows preview evidence and verification

This matrix is for the **private preview**, not a Windows support announcement. The candidate's current Node-based test result is bounded to the exact SHA below. The local process fixture prepares the next check without adding a workflow, service, runtime permission, or dependency.

| Capability | Windows label | Evidence or remaining check |
| --- | --- | --- |
| Locked Node 22 install and selected tests | Limited | Windows Server 2025 x64 (build 10.0.26100.0), Node v22.24.0 and npm 10.9.9, passed the three reviewed documentation/lifecycle-schema/output normalization files for `167835b35371413020a7d86cf9ae3bf32c6ba3ac` in [run 50195580211](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50195580211). That was a repository dependency install with scripts and optional native dependencies omitted, not a global install or service setup. |
| Console foreground start, loopback health and restart | Limited | Not yet measured on Windows. The fixed fixture exercises the existing Node entry point and checks the same private store after process restart. |
| Trusted manifest Worker start/stop/restart, crash recovery, and Unicode paths | Limited | Not yet measured on Windows. The fixture checks real subprocesses and durable queue state under paths with spaces, accented and non-Latin characters. It uses a fixture clock to make the two crash boundaries and lease/backoff deterministic. |
| Windows interactive shutdown / service manager / unattended restart after reboot | Unsupported | No shipped or verified Windows service integration. The fixture only verifies forced termination of owned Windows processes; Node's programmatic stop is not a Windows console Ctrl+C or a service-control test. |
| Executable app sandbox / hard host resource quotas | Unsupported | No executable app runtime or verified Windows isolation. The manifest validator uses one fixed trusted child and validates data only. IPC, reduced environment and V8 limits do not make it a sandbox. |
| Optional native terminal and global package installation | Limited | Unverified by the selected run and excluded from the process fixture. A separate [native ConPTY guest fixture](terminal-runtime.md#native-windows-11-conpty-fixture-pending-guest-run) is written but has not been run. Do not use the selected run to advertise terminal or global install support. |

## Fixed verification on a disposable Windows VM

Use a dedicated least-privilege test account and a local NTFS volume. Start from a clean private checkout of the **exact candidate under review** with Git and Node 22 already installed. Do not use a production machine, mapped drive, real credentials or real project data. Restrict egress to the documented public registry during the locked install, then block external egress while allowing localhost for the process fixture; the script does not configure host networking or claim an isolation boundary.

From that checkout in PowerShell, substitute the independently verified full SHA. Run each command only if the preceding command succeeded. Use the OS-provided npm command shim rather than changing execution policy. Keep the report outside the checkout so the clean-worktree check can verify what ran.

```powershell
$expected = '<full candidate SHA>'
if ((git rev-parse HEAD).Trim() -cne $expected) { throw 'Wrong checkout' }
node --version
npm.cmd --version
npm.cmd ci --registry=https://registry.npmjs.org/ --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw 'Locked install failed' }
# After the install, block external egress and keep localhost available.
$report = Join-Path $env:TEMP 'agent-os-windows-platform-smoke.json'
node ci/agent-os-platform-smoke.js $expected | Tee-Object -FilePath $report
if ($LASTEXITCODE) { throw 'Platform fixture failed' }
```

The standalone fixture starts the shipped Core against loopback only. While it stays available, it starts and stops the existing CLI Worker, confirms Core does not take over the stopped Worker's queue, then restarts the Worker. It binds each actual CLI result to the exact durable task and attempt, verifies the initial absence of a daemon check, and confirms a healthy Core does not refresh a stopped Worker's historical check. Both exact attempt identities and the last check survive Core restart. The real one-slot Worker records its exact bounded slot sample (`configured`, `inUse`, `peakObserved`); the stopped process and a Core restart preserve that historical sample and timestamp. Neither a recent timestamp nor the recorded `inUse` is liveness. It stops its own fixture controller separately after durable claim and after genuine validator proof, then verifies no early retry, bounded backoff, and recovery of verified proof without replay. It takes no path, target, manifest or executable arguments. It creates and removes its own scratch paths and only controls processes it starts. Retain the install exit status, Node/npm versions and the JSON report together. No pass report is printed if a check fails. Do not rerun on a shared or real store if a fixture fails.

For a separate Linux measurement using the repository's loopback-only namespace, install the same locked dependencies with scripts and native optional dependencies omitted. Then run `bash ci/test-network.sh node ci/agent-os-platform-smoke.js FULL_EXPECTED_SHA` from the clean private checkout. Keep the Linux report separate. Linux uses graceful SIGTERM for idle Worker/Core shutdown and a forced process stop at the two explicit crash boundaries; it cannot prove either Windows console or service controls.

To re-evaluate deployment support, first review the private candidate in the disposable Windows VM. Then verify a proposed service-manager configuration, service identity and data ACLs, explicit start/stop and reboot restart on the intended Windows release. Treat failure or skipped evidence as incomplete, and publish Supported only for the exact capabilities and platform that pass. No production setup or wider CI run is part of these commands.

## Manual private global-prefix check (OPS-703, pending Windows execution)

This checks the current private `structured-ai` tarball and installed legacy `agent.cmd`, not a rename, clean native dependency setup, or package publication. Prepare the exact candidate on Linux first. Use a new owner-only directory outside the checkout, then run:

```sh
bash ci/agent-os-reviewed-package.sh FULL_SOURCE_SHA PRIVATE_OUTPUT_DIRECTORY
```

The preparation keeps the actual tarball and its source-bound `archive-audit.json`. Verify the report's `testedSha`, `archiveSha256` and `exactPayloadPass` and transfer the reviewed archive to the disposable guest. Do not download or unpack a different archive. Use a separate branch checkout at the same SHA. In a Windows 11 guest that meets the earlier fixture prerequisites, with the reviewed Node 22 installer and bundled npm, run this from an interactive PowerShell terminal:

```powershell
node ci/agent-os-windows-prefix.js C:\path\to\reviewed.tgz FULL_SOURCE_SHA ARCHIVE_SHA256
```

The check insists on the paired source SHA and exact archive bytes before installing. It uses empty npm configs and a fresh cache/prefix in that guest, disables npm scripts/audit/funding, and reads only public dependency packages. Allow public registry access only for this phase. When the fixture asks, disconnect external networking for **the guest only** and confirm in the terminal. It then exercises the installed npm-generated `agent.cmd` for the version and uses the installed entry point for the two loopback Core boots. Restoring host networking, guest provisioning, native dependency setup, service registration and publication are not part of the check. A valid result reports the exact source/archive SHA, versions, sanitized dependency tree, passed checks and exclusions. The network switch is operator-attested, not a tested firewall. Missing evidence or an interrupted run is pending, not success. Keep this result separate from the Windows Worker process check and any later native service test.

## Compare exact portable process reports (QA-006, target runs pending)

Keep the Linux and **native** Windows reports from `ci/agent-os-platform-smoke.js` as separate UTF-8 JSON files (PowerShell may need explicit UTF-8 output). Do not substitute WSL, the old Windows Server CI result, or a Linux guest report for the Windows half. After both operator-controlled runs at the same clean private SHA:

```sh
node ci/agent-os-compare-platform-evidence.js FULL_SOURCE_SHA LINUX_REPORT WINDOWS_REPORT
```

The comparator rejects unknown, incomplete, duplicate-platform and mismatched-source records and retains the distinct Linux versus Windows stop semantics. A matching JSON shape is not independent attestation, release approval, or proof of the excluded host service, global prefix, sandbox, native terminal, Docker, or full CI tests. Preserve the original execution logs separately; no tests or target setup are started by the comparison.

## Dedicated native SCM Worker fixture (OPS-702, build and run pending)

This separate source-only fixture exercises real Windows Service Control Manager start, stop and restart for the fixed validation Worker. It is **not** a supported native service release, Windows App sandbox, or a production installation command. Do not use the Windows host, WSL, real credentials/config, or an existing service name. Approval of the disposable test guest and of these guest-only steps is required before running them.

1. In the approved native Windows 11 guest, use a new private test directory with a space and a non-ASCII character in its path. Keep the exact clean source checkout separate. With the reviewed Microsoft C toolchain, build `agent/os/native/windows-validation-service.c` from the exact source with `cl /nologo /W4 /O2 ... /link Advapi32.lib`, setting the executable output name `agent-os-fixture-worker.exe` and keeping **all** compiler output in that fixture directory, outside the checkout. Record compiler output and stop on warnings or failure. This source has not been compiled or run as a service yet.
2. Stage the verified Node 22 `node.exe` beside it. Under `runtime`, stage the audited candidate runtime and locked runtime dependencies installed with lifecycle scripts disabled; there must be `runtime/bin/agent-os-catalog.js`. Separately create empty `store` and `work space` directories. Give a dedicated unprivileged guest service account Read & Execute on the fixture binaries/runtime and Modify only on those two synthetic data directories. The service binary refuses LocalSystem, built-in service accounts, and Administrators. Reparse paths are refused. The test code does not attest ACLs or create the account. Verify the ACLs and restrict guest egress before launch; this Job Object confines the child lifecycle/process count, not files or networking.
3. Confirm `AgentOsFixtureWorker` does not already exist. An authorized guest operator may create **only** that disposable service with the exact quoted full image path, no extra arguments, and the dedicated account. Use the local guest credential prompt to apply the account; never pass its password as a command argument or chat message. Do not configure automatic recovery or use an existing service account for this first run. No program in this repo creates, edits, starts, or stops the test service for you.
4. Run `node ci/agent-os-windows-service-evidence.js prepare FULL_SOURCE_SHA FIXTURE_DIR 'GUESTNAME\fixtureaccount'` while SCM reports the exact fixture stopped. Start only that service in the guest and run the same command with `started`. Stop only that service and run `stopped`. Start it again and run `restarted`. The evidence requires the same exact image, Node and entry bytes, expected SCM identity, a new invocation, the second task still queued while stopped and then completed once, and the first verified attempt unchanged. On any divergent identity, unexpected file or failed phase, stop and inspect the named fixture; do not retry against a different service. Remove the fixture service from the disposable guest only after verifying it is the exact staged service.

The native SCM stop force-terminates the fixture Job Object. That is not graceful Node shutdown. The existing portable Windows Worker fixture separately tests forced crash/lease recovery and accented/Unicode paths. Active native SCM crash plus retry, guest reboot, native PTY, real App isolation, and supported production service setup are not exercised by this check.
