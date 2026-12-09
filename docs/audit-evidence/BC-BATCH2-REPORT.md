# B+C batches 4-6 evidence (no fa/RTL per owner 2026-12-09)

Branch `vibe/bc-acceptance-bc`, draft PR #119 (base main). Owner dropped Persian/RTL entirely: no Vazirmatn, no direction.js, no ?lang=fa, no logical-props-for-RTL work, EN-only UI. Timezone checks stay locale-neutral.

## Batch 4 — commit 9e7a2a0
- F0-6 ui-next flag (`web/public/theme.js`): `?ui=next|stable|default` persists to `structured-ai-ui`, toggles `<html>.ui-next` + `data-ui`; `StructuredAiTheme.ui/setUi` API. Without flag: no class, baseline unchanged.
- G6-1: `budget` group right after `endpoint.*` in GROUP_ORDER (run budget/timeouts surface first).
- Q7-3: `test/ui/timezone.test.js` 3/3 — clock() equals local en-GB wall time; UTC vs Asia/Tehran child-TZ runs differ +3:30; Intl cross-check. No Persian strings.
- Q7-6: `ci/visual/capture-after.js` covers 360/390/412 + 768x1024 + 1440x900 (desktop chrome: isMobile/hasTouch off). Wide console uses side nav, so mobile-tab clicks are skipped there and a single `console-wide` shot is taken instead (0 clickErr; the first run proved the tabs do not exist at >=768px).
- 62-shot baseline `docs/audit-evidence/screenshots/after/`: 0 hOverflow, 1 console error (pre-existing favicon 404 on light-360-home-dashboard, also in batch 1), 0 clickErr.
- check-catches 39/39 unexplained 0 (removed 2 needless empty catches the batch-3 capture file added, kept the puppeteer-optional one with reason).
- test/ci/test-groups.test.js: excluded `test:visual` from generated-scripts check (browser PNG capture, not a TAP group — same category as coverage/benchmark); 5/5.
- test:ui 19/19 in 120.2s (incl. new timezone test); formatters 4/4; file-size / architecture pass.

## Batch 5 — commit db688c6 (F0-3 gallery)
- `web/public/dev/gallery.html` + `gallery.css`: dev-only page (not linked from the app, no mockup needed) rendering the REAL modules — vendor/icons.js 40 glyphs, statusChip x9, banner x3 tones, field x3, listRow x2, emptyState, formatBytes table, live toast/sheet demos. Live parity line: ui/icon.js x vendor/icons.js 21/21. Follows System/Light/Dark via theme.js; CSP-clean (static file, auto sha256).
- Evidence `docs/audit-evidence/ui/gallery.png` (150 KB, full page): 40 icons / 9 chips / 3 banners / 3 fields / 2 rows, zero JS errors (only the pre-existing favicon 404).
- Found while building: `field()` returns `{element, input, setError}`, not a node — gallery mounts `.element`.

## Batch 6 — commit aab7945 (axe-driven Q7-1/B1 + Q7-4)
- axe-core (light, 390px) before: home 2 violations / 1 serious (color-contrast `.up`); console 3 / 1 critical (aria-allowed-attr #task) + 1 serious (color-contrast #gatewayHealth). Gallery 0.
- After: home 1/0, console 2/0, gallery 0/0. Zero critical/serious on all three pages (Q7-4 gate). Raw JSON: `docs/audit-evidence/ui/axe-{home,console-chat,gallery}.json`.
- #task textarea gets role=combobox (the @-mention listbox popup makes expanded/controls/autocomplete legal). Tradeoff recorded: axe minor aria-allowed-role (textarea has no permitted roles) replaces the critical; moderate page-has-heading-one remains (h1 change needs mockup sign-off). Both non-gating.
- Root cause of both contrast hits: text sitting on its own soft tint over the #f4f6fb page bg, not on white. Measured (WCAG ratio): ok #0f8a59 4.38, warn #a86b06 4.40/4.05, bad #cf3046 4.39 — all < 4.5 in light.
- Light tokens: --s-ok #0f8a59 -> #0d7f52 (5.03:1 both directions), --s-warn #a86b06 -> #8f5c05 (5.67 / 5.22 on soft), tints realigned. Dark --s-ok/--s-warn already pass (5.20 / 5.68).
- New --s-ok-strong (#0a6b42 L / #22a06b D, 5.61 / 5.20 on tint) + --s-bad-strong (#b92f43 L / #e5484d D, 5.14 / 4.67 on tint), applied to text-on-tint pairs: health chips, status-pills, loop.stopped, badges, skills/agents msgs, home-state-badge.idle. Plain-bg usages keep --s-ok/--s-bad (pass).
- tokens.test.js 7/7 (it caught gallery.css using nonexistent --s-muted -> --s-text-muted).
- 62-shot visual baseline refreshed after the color change: still 0 hOverflow, 0 clickErr, same single pre-existing 404.

## New regression guard
- test/ui/gallery.test.js 4/4 (registered in ui group): asset/import resolution on disk, live 40-icon parity, English-only guard (no \\u0600-\\u06FF, no rtl, no Vazirmatn).

## Recorded blockers (not silent skips)
- S7 replays: no provider keys on the project server (checked presence only) — needs owner keys; would also spend quota.
- Q7-5 lighthouse: ATTEMPTED, blocked in this environment. Installed lighthouse (npm, --no-save) and ran mobile (default Moto-G emulation) against the ephemeral server: attempt 1 hit the 300s spawn timeout (ETIMEDOUT, zero output); attempt 2 (home only, perf+accessibility categories, 600s budget) produced no output file past 210s and was terminated. Likely cause: the app's long-lived connections keep the page from settling for stock lighthouse runs. Needs a CI lane with a longer budget and/or gather-mode config (--pause-after-load, explicit wait strategy). Axe (above) stands as the current a11y evidence; no perf numbers are claimed.
- S2-2 full bottom-nav reorder (Chat Files Terminal Run More + Run hub): needs approved mockups per the tracker's own gate; tab-run testid (U6/U11 automation) already on Execution.
- 28 missing screen mockups, Q7-7 real device: need owner approval / physical device.
