# BC batch 15 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Small-gap batch (no product-code change).

## W4-6 Templates — verified + locked
- web/public/app/task-templates.js: localStorage-backed service with
  injected adapter; save validation, duplicate-name guard (+overwrite),
  search (name/content/category), export/inspect/import, delete, use
  recency. Controllers add search/list/editor modal + Undo delete path.
- New test/ui/task-templates.test.js 5/5 (registered in ui group).
- test/ci/test-groups.test.js 5/5 with the new file registered.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
## Open next
- W4-7 Schedules (cron-text covered; New-Job contrast case open),
  C3-12 Discussion, 28 mockups, 11.5px/44px mockup-gated triage.
