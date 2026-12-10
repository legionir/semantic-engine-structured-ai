# BC batch 8 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Owner rule: English only, no Persian/RTL work.

## New regression guard
- test/ui/no-native-dialogs.test.js 1/1 (registered in ci ui group):
  B12/F0-3 phase-6 lock-in — zero confirm(/alert(/prompt( in first-party
  web/public code. web/public/vendor/** excluded (third-party bundles).
  Single documented exception: xterm.module.js link-click guard
  (confirm("Do you want to navigate to ...")) — library security prompt.

## Verified existing evidence (re-run this batch)
- test/ui/backoff.test.js 5/5 — B4/S2-4: doubling schedule w/ cap+jitter,
  Retry-After (seconds or HTTP date) wins over shorter backoff.
- test/runs/queued-event.test.js 4/4 — RT-20/R37: lone runs emit no
  run:queued; waiting runs announce matching project/worker counters.
- test/tools/git-init.test.js 3/3 — RT-23/R28: creates repo, honours
  initial_branch, declared+implemented+gated; contract test lists git_init.
- test/providers/rate-limiter.test.js pass — RT-08: shared token bucket,
  Retry-After endpoint block, cancellation (exit 0).
- test/runtime/rt-findings.test.js pass — includes review-#6 decision:
  fs_append intentionally does NOT exist; chunked writing = fs_edit +
  apply_patch (WRITE_TOOLS contract). RT-03 append-mode criterion is met
  by fs_edit/apply_patch; corrective notice after 2nd identical failure
  lives in agent/runtime/ActionProcessor.js:141. Doc-update candidate:
  tracker RT-03 wording still names fs_append — propose reword, not code.
- node ci/check-syntax.js: Syntax OK across 652 JS/MJS files (was 651).
- test/ci/test-groups.test.js 5/5 with the new file registered.

## Still blocked (evidence, not silence)
- §7 real-provider replays: NO provider keys in server env
  (HYPE=0 OPEN=0 ANTH=0 DEEP=0 via presence-only check, values never read).
- S2-2 full bottom-nav reorder (Terminal·Files·Chat·Projects·More today,
  spec wants Chat·Files·Terminal·Run·More): needs approved mockups per
  tracker gate. tab-run testid (U6/U11) already on Execution button.
- Q7-7 device: needs physical Android device.
- Q7-5 lighthouse: environment-blocked (recorded batch 7).

## Still open (next batches)
- RT-10: 80% budget warning + extension UX (0 UI hits).
- RT-09: TTFB visible in Usage/Execution (0 UI hits).
- B7/F0-4 zero-clipped-labels audit across 40 pages; B8 360px overflow
  audit; M5/G6 per-screen evidence; tracker §2/§10 hygiene.
