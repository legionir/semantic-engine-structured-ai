# BC-BATCH15-REPORT — Q7-5 lists virtualization + perf spot-check (batch 21)

Branch: `vibe/bc-acceptance-bc`. Q7-5 acceptance: Lighthouse mobile ≥90
for Home/Chat; INP <200ms; LCP <2.5s Moto-G; Events/Logs/Skills
virtualized.

## 1. Lists are now windowed (done)
- New shared component `web/public/ui/list-window.js`: `windowRange`
  (pure math) + `WindowedList` class component (no hooks in the codebase):
  rAF-throttled scroll listener, measured row height with static fallback,
  top/bottom spacer rows preserving scroll height, full render below 40
  items / when disabled (expanded rows) / when no layout box is
  measurable (layout-free pages render everything instead of a wrong
  window — correctness first).
- Wired into `web/public/app/logs-view.js` (2000-entry ring, newest
  first) and the Events modal (`web/public/app/event-view.js`, up to
  5000-entry buffer, newest last, pinned to the end on open via
  `stickToBottom`); Skills stays bounded at 30 (`rankSkills` limit —
  one screenful, nothing to window).
- CSS: `ul.log` is now the modal's scroller
  (`panels-chat.css`: `overflow-y:auto` on the existing flex child);
  spacer reset selector outranks `.log li` padding
  (`operator.css`).
- Tests: new `test/ui/list-window.test.js` 9/9 (window math, threshold,
  spacers, scroll-total conservation, no-layout fallback, disabled);
  registered in the ui group. Caught and fixed during development:
  `ui.test.js` interim-final scenario (window hid newest rows behind
  scrollTop 0 → events list now pins to the end on open, matching its
  newest-last order) and one template backtick typo (modules syntax
  gate caught it).
- Results after fix: `ui.test.js` 213/213, reactive 60/60,
  modules 11/11, logs-view 5/5, full ui group green,
  `check-catches` 39/39 (one new swallow in the first lighthouse-spot
  draft removed via `BestEffort.settle`), `node --check` clean on all
  touched files. Visual baseline re-run (`ci/visual/capture-after.js`)
  to confirm pixel-level no-regression on the touched lists.

## 2. Lighthouse score: environment-blocked (3rd attempt, new evidence)
- `lighthouse` 13.7.0 runs on this box and launches Chrome fine
  (verified: `about:blank` reaches "Killing Chrome instance").
- `ci/visual/lighthouse-spot.js` (same boot recipe as capture-after:
  ephemeral port, fixed token, stub model, `shell:true` spawn fix,
  `BestEffort.settle` for the server close) hangs per page:
  `spawnSync cmd.exe ETIMEDOUT` at the 240s cap on both Home and
  Console — same stall as batch 7. The app's persistent event stream
  keeps the audit's gathering phase from settling on this host.
- Verdict: the ≥90/INP/LCP numbers cannot be produced here; the
  windowing + bounded lists above are the shippable perf work, the
  formal score stays blocked with this evidence. Re-run on any Linux
  CI runner with Chrome to close it.
