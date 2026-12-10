# BC batch 13 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Small-gap batch (no product-code change).

## M5-4 Logs — verified + locked
- web/public/app/logs-view.js already implements the full M5-4 contract:
  summary counts as level shortcuts, minimum-level + source + text
  filters, two-line expandable rows, Clear with clearedThrough hidden
  while Undo waits (undoMs 6000).
- New test/ui/logs-view.test.js 5/5 (registered in ui group): level
  filter + newest-first, source filter, text search, clearedThrough
  hide/restore, subtitle counts.
- test/ci/test-groups.test.js 5/5 with the new file registered.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
## Open next
- W4-6 Templates, W4-7 Schedules, G6-3 MCP form, C3-12 Discussion,
  28 mockups, 11.5px/44px mockup-gated triage.
