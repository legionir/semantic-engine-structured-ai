# BC batch 17 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. W4-7 + Q7-4 spot-check batch, two real fixes.

## W4-7 Schedules — verified + fixed
- Implemented before: New job is .chip.button.primary (tokenized button
  styles); invalid cron blocks submit + inline alert (schedule-cron-note
  bad + role=alert); Run now/Turn on-off/Webhook/Delete actions present.
- New ci/visual/axe-spot.js (reusable): boots the app like capture-after,
  opens the Schedules dialog + New-job form, runs axe light+dark,
  writes docs/audit-evidence/ui/axe-schedules.json.
- Found 2 serious, both fixed:
  1. aria-dialog-name (both themes): Modal.open set role=dialog with no
     accessible name. Fix in web/public/modal.js: every dialog now gets
     aria-labelledby pointing at its visible h2 title (unique id) — fixes
     ALL dialogs, not just Schedules.
  2. dark color-contrast on #workspace: --s-text-faint (#6d7899) on the
     dark bar is ~4.4:1. Fix in app-project.css: workspace path uses
     --s-text-muted (passes both themes).
- After: light 1 violation / 0 serious+critical; dark 1 / 0. Remaining:
  #task aria-allowed-role minor (known combobox tradeoff, batch 6).
- Full ui group: 24/24 passed (modal change covered by dialog scenarios).
- Note: a first modal.js edit referenced titleText before init (TDZ) and
  broke ui.test.js; caught by the suite, fixed (labelledby set after the
  h2 is created), suite green again.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
## Open next
- 28 mockups, 11.5px/44px mockup-gated triage.
