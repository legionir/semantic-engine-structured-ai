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

The corpus is not a stress or concurrency limit test. High-water RSS and point RSS are not promises about future loads. Measured sizes exclude browser and model processes. In-process Core counters and samples do not impose CPU or memory quotas. The separate manifest validator starts with fixed V8 settings of 64 MiB old space and 4 MiB semi-space, a 2.5 second wall deadline and a 1 second lease heartbeat. The benchmark and operator `doctor` report these configured values. Child fixtures check the effective Node heap limit despite a different parent `NODE_OPTIONS` value, then validate an 8,000-byte maximum text-widget body in the real child. These settings do not cap total RSS, native allocations or CPU, and do not apply to arbitrary app code. The existing preview serializes validation children, uses a fixed child deadline and caps queue file size and entries. It does not establish app-runtime isolation, cross-platform enforcement, load shedding, or health and resource budgets on a reference VPS. Repeat on a separately approved target before setting release thresholds.


**Core resources** in Desktop System provides a separate administrator-only snapshot without running a benchmark. It reports V8 heap used and limit, Core RSS, and accumulated process CPU. The watch/high labels use 75%/90% of the V8 heap limit, not RSS, host memory or machine CPU. It refreshes only when opened or requested. No enforcement, automatic throttling, provider activity or Worker/host measurement is implied.

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/core-resources.test.js
AGENT_ENV_FILE=none bash ci/test-network.sh node ci/visual/agent-os-core-resources-smoke.js /tmp/core-resources.png
```
