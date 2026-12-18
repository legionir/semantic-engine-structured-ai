# OPS-705: local preview measurement

Run against a clean checkout and record its commit, Node version, operating system, architecture, host sizing and runner limits alongside the JSON:

```sh
git rev-parse HEAD
bash ci/test-network.sh node ci/agent-os-benchmark.js
```

The loopback namespace and the fixture's separate temporary Core home keep this check away from live stores and providers. It uses the actual Core HTTP server, private preview queue, Worker adapter, and validator. It does not start a service unit, provider, executable app, or production Agent run. The benchmark fails on incomplete validations or health responses. It has no machine-speed assertion.

| Signal | What is measured |
| --- | --- |
| Warmup and idle Core | Spawn to first successful health response; then about one second of elapsed time with no load. Report CPU delta including the sample overhead, plus RSS at the end of idle. |
| Core during the corpus | One authenticated loopback health probe per job, at most one outstanding. Report completed probes, p50/p95, Core CPU delta, resident size at the end, and the Core process high-water RSS since startup. |
| Queue driver | Time to enqueue 16 small static manifests; wall time for the corpus; p50/p95 of each claim-to-finalize cycle, including child startup. Also report driver CPU per fixture, sampled RSS, and final persisted queue bytes. |
| Validation child | One outstanding child per job, one accepted attempt each. The existing reply reports CPU for schema validation and hashing and a point RSS. The Linux harness separately reads `VmHWM` when it receives each reply and reports how many of 16 observations were available. Missing samples are unknown, and activity after the reply is not measured. |

The corpus is not a stress or concurrency limit test. High-water RSS and point RSS are not promises about future loads. Measured sizes exclude browser and model processes. In-process Core counters and samples do not impose CPU or memory quotas. The separate manifest validator starts with fixed V8 settings of 64 MiB old space and 4 MiB semi-space, a 2.5 second wall deadline and a 1 second lease heartbeat. The benchmark and operator `doctor` report these configured values. Child fixtures check the effective Node heap limit despite a different parent `NODE_OPTIONS` value, then validate an 8,000-byte maximum text-widget body in the real child. The baseline V8 settings alone do not cap total RSS, native allocations or CPU, and do not apply to arbitrary app code. The default preview runs one validation child per daemon, uses a fixed child deadline and caps queue file size and entries. It does not establish app-runtime isolation, cross-platform enforcement, load shedding, or health and resource budgets on a reference VPS. Repeat on a separately approved target before setting release thresholds.


## Optional Linux kernel limits for the fixed validator

Set `AGENT_OS_ENFORCE_LINUX_VALIDATOR_LIMITS=1` only for the local validation Worker process where trusted `/usr/bin/prlimit` is available on Linux x64 with Node 22. It is a deployment setting, not a Console setting, package grant, or an app execution mode. The default keeps the existing V8 and wall-deadline behavior on supported platforms. The opt-in adds these hard per-child Linux limits:

| Kernel limit | Value | Boundary |
| --- | --- | --- |
| CPU time (`RLIMIT_CPU`) | 2 seconds | CPU time for that process; the separate 2.5-second parent wall deadline still applies. |
| Virtual address space (`RLIMIT_AS`) | 1,536 MiB | Virtual mappings, including Node's up-front reservations. This is not a hard RSS or whole-service memory quota. |
| Core dump size (`RLIMIT_CORE`) | 0 | No core dump from this child. |

The entry point, args and workspace stay fixed, and the validator does not inherit `NODE_OPTIONS` or the operator's credentials. Before taking the first claim, the Worker checks that the trusted limiter and fixed Node child can start with the requested limits, without IPC or project data. Unavailable platform, untrusted path, incompatible Node startup or a tighter inherited hard limit fails closed; the fixture verifies that this does not consume an attempt or start the daemon. `doctor` reports whether the profile is requested and the launcher is present. That report is not a measurement of a live child. This is not a security sandbox or a budget for arbitrary code, simultaneous workers, the Core, or production deployments.

The kernel fixture runs only fixed local validators against generated data and checks `/proc/self/limits` inside a real child. It passed on Ubuntu 22.04.5 x86-64 with Node 22.24.0 and util-linux `prlimit` 2.37.2. On a disposable runner with normal root ownership visible, run `AGENT_ENV_FILE=none AGENT_OS_TEST_REQUIRE_KERNEL_PROFILE=1 node --test test/agent-os/worker-kernel-limits.test.js`. The fixture-only flag requires the real kernel probe and errors instead of substituting the unavailable-platform checks. The repository's user-mapped loopback namespace can make host root-owned binaries appear unmapped; the opt-in intentionally refuses that condition. In the ordinary masked namespace the tests assert that refusal before claim and do not claim kernel enforcement. The focused kernel fixture makes no HTTP calls and was also traced with no IPv4/IPv6 sockets. Existing default-profile process and HTTP fixtures still use the loopback namespace.

## Optional parallel manifest validation

`AGENT_OS_VALIDATOR_MAX_PARALLEL` is a deployment-only setting for the standalone `worker`: `1` by default or explicitly `2`, `3` or `4`. Other values fail closed before readiness or a claim. It is not modifiable from Console, and it does not change `work-once`. Each slot claims only due manifest validation work through the same private queue and runs the existing fixed child with the same lease, wall deadline and optional Linux limits. Graceful stop stops new claims and lets already claimed attempts settle. No generic task or App can use a slot.

`doctor` reports the configured slots for a new daemon (`null` for invalid configuration); it does not inspect a running daemon. The standalone daemon's ready message reports `parallelism`; on a clean stop it returns `parallelism` and `peakInFlight`, the maximum number of this process's claimed, unsettled attempts. It is not an OS process count, health check, or measure of host load. The shared last-check file still has no process identity. Two separate daemon processes each have their own cap, so the configured number cannot be used as a combined memory or CPU limit.

The focused fixture runs real fixed validator children against disposable queued manifests, verifies two simultaneous claims while remaining due work waits, fills and refills four slots, and shows that a stop drains only already claimed work. Held and future tasks stay untouched. This is local fixture saturation at a declared cap, not workload throughput, arbitrary-app resource isolation, or target-host evidence.

**Core resources** in Desktop System provides a separate administrator-only snapshot without running a benchmark. It reports V8 heap used and limit, Core RSS, and accumulated process CPU. The watch/high labels use 75%/90% of the V8 heap limit, not RSS, host memory or machine CPU. It refreshes only when opened or requested. No enforcement, automatic throttling, provider activity or Worker/host measurement is implied.

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/core-resources.test.js
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-core-resources-smoke.js /tmp/core-resources.png
```
