# BC batch 11 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. B7/F0-4 + B8 + F0-1-typography audit batch.

## Visual baseline (fresh, post-fix): 62 shots
- hOverflow: 0 pages (B8 page-overflow: clean at 360/390/412/768/1440).
- clipped: 26 (was 36). All remaining carry the full text in title=:
  workspace path, terminal-cwd, files-head-meta.
- tinyText: 61 (was 129).

## Fixed this batch (no visual-design change beyond F0-1 mandate)
- web/public/app/panels-controller.js: #workspace title now carries the
  full workspaceDir (was generic tooltip); matches S2-1 "full title
  accessible" rule.
- web/public/app/mobile-tabs.js: fillSheetProject copies the workspace
  title into #mobileSheetWorkspace (was title-less).
- web/public/app.css: .brand .status-pill 9.5px -> var(--fs-xs),
  .brand #gatewayHealth 10.5px -> var(--fs-xs) (F0-1 zero-below-12px;
  app-project.css already declared the token intent). Verified: -48
  tinyText hits (24 gatewayHealth + 24 statusText), ui 21/21 still green.
- ci/visual/capture-after.js: audit now records clippedEl/tinyEl
  descriptors; skips .visually-hidden (killed 10 homeProjectsTitle false
  positives) and font-size:0 icon-button SR text (killed 20 runButton
  false positives).

## Open, with precise location (mockup-gated, NOT silent)
- 61 tinyText hits at 11.5px: composer chips/selects/actions
  (app.css .composer-tools/.effort-control/.actions) + Changes/Review
  page tabs + terminal DOM text. Bumping these to 12px changes the
  approved Chat/composer look (C3-2 derives from approved mockup) — left
  for the mockup pass; audit now names every instance.
- 496 smallTargets (<44px): mostly icon buttons (30-40px refresh/menu)
  and widget meter text; per-element 44px triage still open (F0-5).
- node-pty AttachConsole error in visual teardown log: harness-only
  artifact on win32, exit 0, 62/62 shots captured.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
