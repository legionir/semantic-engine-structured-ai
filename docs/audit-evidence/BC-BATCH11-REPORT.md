# BC batch 16 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Small-gap batch with one real UI fix.

## C3-12 Discussion persona chips — fixed + verified
- Gap found: persona picker rendered a visible native checkbox
  (discussion-view.js .persona-box had no hiding rule), had no
  :checked selected styling, and chips were 42px (0px at >=640px).
- Fix in web/public/styles/dialogs-discussion.css (no behavior change):
  input stays in DOM + tab order but is visually hidden; the chip is
  the visual control with :checked accent styling and :focus-visible
  outline; min-height 44px on all widths.
- Behavior preserved: failures.js persona-picker scenario (queries
  .persona-box, toggles, checks .checked) passes unchanged.
- Full ui group: 24/24 passed (121.3s). Fresh 62-shot baseline after
  the fix: hOverflow 0, clip 26 (all titled), tiny 61 — no regression.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
## Open next
- W4-7 Schedules New-Job contrast case, 28 mockups, 11.5px/44px
  mockup-gated triage.
