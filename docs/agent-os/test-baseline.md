# Test and CI baseline (BASE-004)

Reference: original unchanged `main` commit `6d2f4133c116691d6363089f1ea9830a3b96fda0`, tree `fabdfb3ca62a79a67dad3347785d29f78ccc0086`. The reference counts and workflow inventory below come from that tree, not from the later Agent OS branch.

## Official checks at the baseline

`npm test` invokes `ci/run-tests.js`. The baseline lists 206 default test files in `ci/test-groups.js`; 12 more P0 integration files and one sandbox integration file are run separately. The default groups cover contracts, core runtime, policy, events, CLI, UI, persistence, web, simulated providers, security checks and end-to-end fixtures. Each listed group has a corresponding explicit runner selector (`node ci/run-tests.js --group NAME`); `npm run test:<group>` is a convenience where defined in `package.json`. `npm run check` parses the Core entry point; `npm run build` parses JS/MJS; `npm run lint` checks syntax, swallowed errors, file size and architecture. They are not a type checker. There is no separate TypeScript or static type-check workflow or package script in this tree. `npm run test:visual` captures the UI; it is separate from the real-browser assertions in CI. `npm run test:coverage` is the local c8 wrapper plus `ci/check-coverage.js`; the CI run is described below.

All seven tracked workflow files were inspected. Checkout and artifact transport are not test verdicts. The P0 report job only posts a PR summary, not a test.

| Workflow | Entry and official checks |
| --- | --- |
| `test.yml` | On PR and `main` push. `npm ci --ignore-scripts`, `npm run check`, `npm run lint`, `node ci/visual/contrast-check.js`. Separate Node 22 slim container builds with Git, installs with `--omit=optional`, and runs `node ci/run-tests.js` without external networking. |
| `p0-regression.yml` | `node ci/run-tests.js --group p0 --out out.txt --junit junit.xml` and the same runner without `--group p0` for the full default suite. Linux Node 20/22/24, Windows Node 22. Linux uses `ci/test-network.sh`; Windows does not get that namespace proof. Linux Node 22 coverage runs c8 with `--check-coverage --reporter=text --reporter=json-summary`, then `node ci/check-coverage.js`. Browser tests: `test/browser/chat-scroll.test.js`, `home-chat-layout.test.js`, `theme-switch.test.js`, `keyboard-motion.test.js`. Browser checks: `ci/visual/lighthouse-spot.js`, `perf-spot.js`, `axe-spot.js`, `contrast-routes.js` and `zoom-check.js`. Also runs `npm run test:p1:benchmark`. |
| `p1-sandbox-integration.yml` | Path-filtered PR or manual run: builds `ci/sandbox-smoke.Dockerfile`, runs `node test/p1/p12.integration.test.js` on Linux as the existing container-isolation and toolchain smoke. |
| `docker-commands.yml` | Path-filtered PR or manual run: builds the checked-in `deploy/docker-compose.bwrap.yml` variant and checks a terminal command plus its workspace-boundary denial in that container. Uses the workflow's own environment; no claim for other deployment targets. |
| `nightly-slow-git.yml` | Scheduled or manual: the ordinary runner in the Linux loopback-only namespace on Node 22, with a 0.4-second Git delay; outputs the same text and JUnit files. |
| `provider-smoke.yml` | Scheduled or manual: `node ci/provider-smoke.js`, configured to require four real providers; it uses deployment secrets and is distinct from local fake-provider tests. |
| `remediation-reviewed.yml` | Push to the specific repository-audit branch: Node 22 slim with no optional dependencies. Runs check, lint, `ci/env-example.js --check`, token contrast and an explicit allowlist of eight fixtures (workflow layout, contrast, CLI workflows, bounded provider streams, project continuation, locks, process recovery, interrupted-resume route) in a network-disabled, read-only container. |

## Exact evidence and decision rule

| Checkpoint | Result |
| --- | --- |
| Exact original `main` | [P0 push](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50046708747): 13 executed jobs green, including [full Windows Node 22](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50046708747/job/154282490637), full Linux Node 20/22/24, metrics and real Chrome. Only the PR-comment job was skipped. [Test push](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50046708956): both jobs, including slim without optional dependencies, green. |
| Original tree on its source commit `94bb7aa11961c2ba6ea00c5986603c574514f479` | Git reports the same exact tree as original `main`. [P1 sandbox integration](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558484), [Docker command smoke](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044558493), and [reviewed audit fixtures](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50044546228) passed. These are results for that source commit and its workflow environment, not new runs of the later branch. |
| Unchanged reference, local repeat | Clean checkout, Linux Node 22.24.0, offline lockfile install with scripts off. Check, build, lint, contract files 11/11, token contrast pairs 46/46, event, project-store and both configuration/route test files passed. The tagged fixture commands exist in `ci/test-groups.js`; the checkout stayed clean. This was a targeted repeat, not a second local full matrix. |
| Initial Agent OS PR head `03a142ab600a904808672d9e86c5f75f4fe8ec4b` | [P0](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50139720626) and [Test](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50139720525) failed the live configuration inventory and exact route inventory in `test/runtime/runtime.test.js` and `test/web/routes.test.js`; the two files passed unchanged at the original reference. The new preview bounds were not classified in the configuration test, and seven added routes changed the expected inventory. This was a candidate regression, not a baseline failure. |
| Corrected PR head `66c94250cf9d752b1ab9c48285b746cd7c694e02` and resulting merge `4bb5aa99f32ceb777bcdf87ba90c3b6310b8e66f` | The correction accounted for preview bounds and added routes without dropping the exact checks. [Corrected PR P0](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50143833298) and [Test](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50143833214) passed. [Merged main P0](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50151318446) and [Test](https://github.com/legionir/semantic-engine-structured-ai/actions/runs/50151318503) passed separately. None of these checked the later private continuation. |

For later regressions, compare the same job, configuration and input on both exact revisions. A failure reproduced with the same cause on the unchanged base predates the candidate; a failure reproduced only on the candidate is a candidate regression. If the environment or baseline result is unknown, report it as unknown instead of assigning blame. A scheduled workflow definition is not proof that it ran at the reference SHA. Exact-base nightly slow Git and real-provider smoke runs were not established or rerun.

## QA-001: local before/after regression gate for the private continuation

Both checkouts were clean and used Linux x86-64, Node 22.24.0, Git 2.34.1 and the same `package-lock.json`, installed with `npm ci --ignore-scripts --omit=optional`. The repository runner isolated fixture homes and `ci/test-network.sh` allowed loopback only. The current private candidate still contains the existing Console/Home views; the Desktop is an additional route. UI and web regression groups ran on both trees, and real Chrome Desktop and accessibility checks ran separately on the candidate.

| Source | Default test files | P0 integration files |
| --- | ---: | ---: |
| Merged `main` before the continuation, `4bb5aa99f32ceb777bcdf87ba90c3b6310b8e66f`, tree `54ac9513aeb6c6a0a266bcfca25026dbc8ca090b` | 218/218 | 12/12 |
| Private continuation after DESK-406, `0c422f42190600c0a033daeac12dadbb9259241b`, tree `815e6070aec5dcd518700e5b23e2c98de23d5eec` | 220/220 | 12/12 |

Matched individual runner verdicts against each exact revision's default and P0 test inventories. All 218 baseline default files still ran on the candidate. It adds `test/agent-os/domain-contracts.test.js` and `test/agent-os/store-migration.test.js`; no baseline default file was dropped. Each checkout was still clean afterward. No candidate-only failure was observed. The first 20 web files passed before the command window expired at 120 seconds on both trees (the existing MCP completion test took 70.7 seconds in each). The ten remaining web tests each passed with a narrower runner selection. The command window was not counted as a suite pass or as a test failure.

Repeat the same comparison on later commits: list groups using `require('./ci/test-groups').GROUPS`, run all non-integration groups with `bash ci/test-network.sh node ci/run-tests.js --group GROUP`, and run `--group p0` separately. For a group exceeding an execution window, use `--group GROUP --only /FILE.test.js` and reconcile the resulting file list against the inventory. Compare a failing file against the same environment and arguments on merged main before assigning a regression. Sorted default inventory SHA-256 (one relative path per LF-terminated line): merged main `41b2dfcce406fb91d105655c6dc0f1a43bcbc428a45dd1e56c55b9e7ce695259`; candidate `2e6f8d26faf0f8ea7e99529d33f00fbb61ac8558f834b9af0a822f53a93a71eb`.

This gate is source-bound and local. It does not certify later commits, real provider calls, the dedicated Docker sandbox job (Docker CLI not available locally), live service-manager restart, or the Windows and remote CI matrices. Do not use historical remote base results as candidate results.

## Critical coverage gaps

| Path | What existing evidence does not prove |
| --- | --- |
| Runtime cutover | Existing recurrence, interruption and recovery fixtures do not exercise a production Supervisor handoff carrying the current run, provider, approval and effect-recovery semantics across restart. |
| Live provider/tool stream | Local fake-provider/protocol tests and the distinct scheduled smoke do not cover a Supervisor cutover with a live provider, pending approval and reconnect. No such new runtime was enabled. |
| Windows deployment and isolation | Windows Node application CI is not proof of Windows service install/restart, app/process isolation or platform permission boundaries. Linux Docker checks apply only to the tested container route. |
| Backups and restart | Legacy project store and recovery fixtures do not cover a coordinated Core/Workspace/Worker backup, empty restore, and real service-manager reboot on a supported target. |
| Performance and UI release | Browser spot checks, accessibility and an event-loop benchmark are not complete Desktop end-to-end concurrency or a resource budget on a reference VPS, and do not cover a future executable App Runtime. |

### Keep the registry fixture offline

The MCP completion route test uses a mock registry on loopback. Its confirmed-install request also refreshes MCP discovery, which may ask npm to start the fixture's intentionally absent package. Run that test with its private empty npm cache and offline child settings intact. The test verifies the saved definition, trust and secret reference without reaching a package registry or executing a cached package. In a loopback-only namespace the prior fixture stalled after OAuth at the registry test, on both merged main and the private candidate. No production downloader, child environment default, or server behavior was changed to fix this test.

### Repeat the current private Desktop browser gate

With Chrome and the optional `puppeteer-core` peer available to Node, run the fixtures against disposable local data:

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-spot.js EXISTING_SCREENSHOT_DIR
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-file-manager.js
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-package-files.js
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-developer-terminal.js EXISTING_SCREENSHOT_DIR
```

The broad fixture expects File Manager and Package Files in the scoped launcher, but their presence does not grant project storage or package install access. It opens built-ins by stable identity. An unsupported card renderer makes the SDK reject the response; the gate checks that no card or window opens and that Retry can recover. The download check verifies the proposed Unicode filename in the UI and exactly one completed local file with the original bytes. Chrome can save a blob under its generic `download` filename even when the proposed name is correct. The gate accepts that exact browser fallback, not arbitrary filenames. These tests do not publish packages or test a production browser host.

### QA-006: Local Linux runtime compatibility after the Editor, Files and native changes

The clean private source checkpoint `1a626f1f111b468812a1928a288f14d48063170d` passed all 56 curated contract files under each of Node 20.20.2, 22.24.0 and 24.24.0 on Linux x64. Each run used the repository's loopback-only test namespace. Node 20 and 24 came from the official Linux x64 archives checked against the respective [`v20.20.2` checksums](https://nodejs.org/dist/v20.20.2/SHASUMS256.txt) and [`v24.24.0` checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt). Test one runtime at a time when comparing results; running all three simultaneously exceeded the available command window, so the interrupted attempts are not counted.

Reproduce on an already verified Linux x64 runtime with its `node` first in `PATH`, exact locked test dependencies, and a clean checkout:

```sh
node --version
git rev-parse HEAD
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/run-tests.js --group contracts
```

This is the curated contract group, not the full P0/default matrix or evidence of Windows, Docker, a service manager, hosted CI, or production deployment. The checked source commit is named above because later commits do not inherit its result automatically.

The later clean checkpoint `55959063d796419afa107908d541e61d5d81fc00` passed the exact private Linux package extraction/restart gate on Node 20.20.2, 22.24.0 and 24.24.0. Each run audited the same 1,322-file tarball (`61aeb2db62cab9d92f31f63548cc7b27aa6ff17cf5e9c971860e81a072609f4c`), exercised the Console editor and Core restart, and ran all 12 installed-creator and 10 private-draft cases from the extracted payload. The separate cached-dependency global-prefix gate passed on Node 22.24.0 only. These checks are not a later all-version contract run, ordinary registry install, Windows setup or service-manager restart.

### QA-006: Exact Linux runtime refresh after the creator and media changes

The clean product checkpoint `57ef126adaf895b103b3d10647f839dcd9ec83de` passed the same 56 curated contract files on Linux x64 independently under Node 20.20.2, 22.24.0 and 24.24.0. The runs were sequential and used the loopback-only test namespace. Each Node archive matched its official checksum, and each executable matched the executable in its verified archive. The [Node 22 checksums](https://nodejs.org/dist/v22.24.0/SHASUMS256.txt) supplement the Node 20 and 24 links above. The refreshed suite includes the installed-creator checkpoint process-interruption fixture and the exact browser file-storage contract, including PCM WAV alignment. On the same product commit, Chrome and the audited private package extraction/restart passed separately; those checks are not asserted for all three Node versions. The standalone native File Manager uses Python/GTK and was not part of this Node matrix. This records local compatibility, not Windows, Docker, service-manager/reboot, hosted CI or a release decision.

The immediate documentation-only checkpoint `972786bbd97029c83f49fbb025eac38f36994e1d` was checked separately for exact private npm extraction and restart on all three Node versions. Each run verified the identical 1,323-file payload (`4714650ffaf58600178b00b66e1bb25e211605696bd7931a7d221596d6681a19`), the exact packed Core flows and restart, 15 installed creator cases, and 10 private draft cases with zero skips in those two focused suites. This refresh does not rerun the ordinary registry install or the separate offline global-prefix gate and does not apply to Windows or production service management.
