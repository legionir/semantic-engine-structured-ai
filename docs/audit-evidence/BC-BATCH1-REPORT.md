# B+C acceptance — batch 1 evidence (branch vibe/bc-acceptance-bc)

Base: origin/main 555408a. Branch commit c9633bc.

## Code changes
- web/public/ui/format.js: TB/PB units (B6/M5-6)
- test/ui/formatters.test.js: TB/PB regression (1048571.3 GB case)
- styles x20 files: font-size 10/11px -> var(--fs-xs); hex -> tokens (F0-1)
- web/public/styles/panels.css: 500 -> 499 lines (F0-1)
- web/public/app/chat.js: 'queued for provider rate limit' (RT-08)
- web/public/index.html: data-testid tab-run/tab-plan/tab-events/tab-logs (S2-2/U11)
- web/public/ui/viewport.js: new shared helper (S2-6)
- web/public/vendor/icons.js: 40-icon ISC set (F0-3)

## Test evidence (project server, Windows)
- node test/ui/formatters.test.js: 4/4 passed
- node ci/check-syntax.js: Syntax OK across 651 JS/MJS files
- node ci/check-file-size.js: exit 0
- node ci/check-catches.js: exit 0
- node ci/check-architecture.js: problems 0
- node ci/run-tests.js --group ui: 18/18 passed in 79.9s
- node ci/run-tests.js --group runtime: 17/17 passed in 53.1s
- node ci/run-tests.js --group providers: 13/13 passed in 40.5s
- node ci/run-tests.js --group persistence: 13/13 passed in 56.4s

## Still open (B+C)
- docs/audit-evidence/ pack for remaining items (this file is the start)
- PR from vibe/bc-acceptance-bc + CI + merge
- 28 missing UI mockups need approval (UI-closure gate, tracker 5.1)
- Q7-7 real-device checklist (needs physical Galaxy A26)
- Section 7 provider replays Run 1-4 (needs API keys)
- S2-6 wiring of viewport helper into composer/terminal (helper created, imports pending)
- F0-3 component gallery page (components + tests exist)
- S2-2 full bottom-nav reorder (old order still in mobile-tabs.js; needs decision)
- before/after screenshots via docs/ui-audit/tools/capture-mobile.js

## Deferred to A (per user order)
- F0-5 ci/visual + test:visual, F0-6/Q7-8 ui-next, Q7-3 Tehran TZ, Q7-2 direction.js, evidence dirs, G6-1 runtime knobs, tracker section 2/10 hygiene
