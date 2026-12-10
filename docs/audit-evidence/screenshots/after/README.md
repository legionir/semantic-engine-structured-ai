# Visual baseline — after B+C batch 1 (+S2-6)

Tool: `npm run test:visual` → `ci/visual/capture-after.js` (F0-5).
Puppeteer-core + system Chrome on the project server (playwright is not installed).
Matrix: 360x800, 390x844, 412x915 x light/dark = 42 shots in `screenshots/after/` + `_audit.json`.
Server: ephemeral (temp workspace/data, stub model, fixed token).

## Results
- hOverflow: false on all 42 shots (no page overflow at 360px+).
- console errors: none, except one 404 on light-360-home-dashboard (asset; TBD).
- tinyText (<12px computed): 0 on home pages; 2-7 on console pages (mono metadata/xterm vendor CSS).
- smallTargets (<44px): 5-15 per page (chips/rows by design; see F0-4 audit note).
- Themes: dark shots 97-99% dark pixels, light shots 1-4% (terminal xterm stays dark ~53% by design).

## Observations (not closing, recorded)
- light-360 terminal shot is light (empty session list) while 390/412 show the dark xterm screen: capture-state variance, needs a seeded terminal session for determinism (W4-1 follow-up).
- tinyText/smallTargets counts are reported, not gated: F0-4/F0-5 gates need thresholds agreed (many small chips are intentional P6 scrollers).
