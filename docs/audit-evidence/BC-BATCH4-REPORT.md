# BC batch 9 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Correction batch: earlier tracker notes marked
RT-08/RT-09/RT-10 UI criteria as missing — re-verification shows they are
IMPLEMENTED (code moved ahead of the notes). No code changes this batch.

## RT-08 client rate limiter — implemented + tested
- agent/providers/RateLimiter.js: shared per-endpoint bucket, 429 Retry-After
  blocks endpoint, cancellation drops queued requests.
- UI wording present: web/public/app/execution-view.js renders
  "Queued by provider rate limit" when progress.rate_limited.
- Tests: test/providers/rate-limiter.test.js pass (batch 8).

## RT-09 adaptive timeouts + TTFB — implemented + tested
- agent/providers/ChatStream.js adaptiveIdleTimeout(): median*2 / max*2 from
  per-model TTFB history (UsageRepository.ttfbStats), 600s cap.
- Reasoning heartbeat: reasoning_content deltas reset the watchdog —
  test/providers/streaming.test.js 15/15 incl. "reasoning_content chunks
  keep the idle watchdog alive" (re-run this batch).
- TTFB UI in web/public/app/usage-view.js: By-model "TTFB median" column,
  Requests "ttfb"/"took" columns, totals avg/median/max line. (Earlier
  "0 UI hits" note was a bad case-sensitive search; corrected.)

## RT-10 run budget — implemented + tested
- Plan-derived budget (3 min/open step, MIN/MAX_RUN_MS_CAP) in
  agent/host/run-lifecycle.js; 80%-used warning emits run:budget_warning
  (agent/host/run-limits.js, once per run).
- UI: execution-view.js ExecutionPanel shows "Run budget is 80% used ·
  Ns remaining" + "Increase by 3 min" (onIncreaseBudget); runtime-state.js
  handles the event; ui scenario covers run:budget_warning.
- Extension: raising MAX_RUN_MS extends the active deadline without
  restart — test/runtime/run-budget-extension.test.js 4/4 (re-run).
- test/providers/streaming.test.js 15/15 (re-run, includes routed
  providers + reasoning-to-console).

## Still blocked / open (unchanged)
- §7 replays: no provider keys on server. S2-2 reorder: mockup gate.
  Q7-7: device. Q7-5: lighthouse env-blocked. RT-11 evidence, B7/F0-4
  clip audit, B8 overflow audit, M5/G6 per-screen evidence, §2/§10 next.
