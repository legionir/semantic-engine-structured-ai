# Visual baseline — after B+C batch 1 (+S2-6)

Tool: `npm run test:visual` → `ci/visual/capture-after.js` (F0-5).
Puppeteer-core + system Chrome on the project server (playwright is not installed).
Current matrix: phones (360, 390, 412), tablet (768), desktop (1440), light and dark = 62 shots in `screenshots/after/` + `_audit.json`. The visual gate requires every filename in `ci/visual/shot-manifest.js` in both fresh and baseline directories.
Server: ephemeral (temp workspace/data, stub model, fixed token).

## Initial phone-only results
- hOverflow: false on all 42 shots (no page overflow at 360px+).
- console errors: none, except one 404 on light-360-home-dashboard (asset; TBD).
- tinyText (<12px computed): 0 on home pages; 2-7 on console pages (mono metadata/xterm vendor CSS).
- smallTargets (<44px): 5-15 per page (chips/rows by design; see F0-4 audit note).
- Themes: dark shots 97-99% dark pixels, light shots 1-4% (terminal xterm stays dark ~53% by design).

## Observations (not closing, recorded)
- light-360 terminal shot is light (empty session list) while 390/412 show the dark xterm screen: capture-state variance, needs a seeded terminal session for determinism (W4-1 follow-up).
- tinyText/smallTargets counts are reported, not gated: F0-4/F0-5 gates need thresholds agreed (many small chips are intentional P6 scrollers).

## Baseline source (UI-0.3 gate)
The PNGs here are rendered by the CI job "Visual baseline (screenshots, Chrome)"
on `ubuntu-latest` with the runner's own Google Chrome, not on a developer
machine: font rasterization differs between OSes and Chrome builds by far more
than the 0.1% gate allows. To refresh them after an intended UI change:

1. push the change; the visual job fails and uploads the `visual-report` artifact;
2. download it and copy its `fresh/*.png` over this folder;
3. push again; the next run must pass, which also proves two runs agree.

`capture-after.js` keeps the shots deterministic: frozen page clock and UTC
zone, no animations/transitions/caret, stubbed widget data, fixed workspace
paths, pid normalization, a plain `sh` with a `$ ` prompt (no runner hostname),
and a terminal wait on "connected" plus a drawn, stable prompt.
