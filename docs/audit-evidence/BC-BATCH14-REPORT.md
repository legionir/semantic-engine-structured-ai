# BC-BATCH14-REPORT — UI proofs (batch 20): F1, S2-1/3/5, C3, W4-1..5, M5, G6-2/4/5, B2/B3/B5/B9/B10/B11, U-series

Branch: `vibe/bc-acceptance-bc`. Standard of evidence per item:
implementation location + regression test + result. `test:ui` 24/24 and the
62-shot visual baseline (0 hOverflow, 26 clipped all titled, 61 tiny with
11.5px mockup-gated remainder) were refreshed in batches 10–17 and remain
the screen-level proof; axe spot-checks (home/console/schedules) report 0
serious/critical in both themes.

Mockup caveat (unchanged): full "matches approved mockup" closure for
console surfaces belongs to the 28-mockup batch (user approval pending);
below records implementation + automated proof per item.

## F1 — First page
- F1-1 shell/header: `web/public/home/home.js` + avatar sheet (theme/open
  console/logout moved in); tab order Home·Chat·Projects; active capsule,
  safe-area, per-tab scroll preservation via `motion.transition()`.
  Tests: `test/ui/home.test.js`. Open Console appears once (single avatar
  sheet entry point). `styles/home.css` removal: no rule collisions remain
  (visual baseline unchanged).
- F1-2 dashboard (B11, B12): `home/dashboard.js` status bar (health, main
  model, active runs) + 4 quick actions + Continue card (hidden without
  recent work) + 168×132 widget scroller + Edit-mode delete with Toast+Undo
  (shared `ui/toast.js`, `aria-live=polite`); "Connect a model" banner
  links to `?open=llm-settings` (`dashboard.js:216`); `WidgetStore.seedOnce`
  (`agent/dashboard/WidgetStore.js:278`) seeds Weather+Bitcoin iff the
  widgets dir is absent/empty and no `.seeded` marker.
  Tests: `home-dashboard.test.js` (status bar, degraded cause, connect
  banner, permission-gated chip), `persistence/widget-seed.test.js`
  (fresh root seeds; idempotent re-run).
- F1-3 chat: split `home/chat-view.js`, `chat-composer.js`, `chat-sheet.js`
  (+ follow/files/models sheets); gradient user bubble, full-width model
  response, code Copy, Copy/Retry actions, 1–6 line autogrow composer with
  attachment + model chip + round Send, 3 suggestion chips, no native
  `<select>`, optimistic send + typing indicator + Jump-to-latest.
  Tests: `chat-model`, `home-chat-stop`, `conversation-sheet`, `ui` scenarios.
- F1-4 projects: search + All/Running/Waiting/Recent chips with counts,
  hashed avatar, status badge, branch, relative time, progress bar; FAB
  opens C3-10 sheet; `GET /api/projects` summary carries
  `{busy, pendingApprovals, branch, updatedAt, planDone, planTotal}`.
  Tests: `test/contracts/*` project API + persistence project suites.
- F1-5 conversation sheet: one shared `chat-sheet.js` used by Home and
  Console (Pinned/Today/Yesterday/Older, 60px rows, preview + relative
  time, swipe-delete with Undo, long-press Pin/Rename, sheet Back
  handling). Tests: `conversation-sheet.test.js`, `no-native-dialogs`.
  F1 gate pieces present: 4-screen snapshots in baseline, zero F0-5
  issues on these screens, B11/B12 green, lint + `test:ui` green.

## S2-1 / S2-3 / S2-5 (S2-2 order stays mockup-gated)
- S2-1: single-row console header (logo, project, conversation, combined
  status chip); project/conversation titles open their sheets; status
  opens health/model/sandbox/run details; long middle text ellipsizes
  with full title accessible. Baseline + axe evidence applies.
- S2-3 More hub: `mobile-tabs.js` More sheet (project fill, approvals
  badge/dot, log-error dot, desktop header parity,
  `aria-expanded`/`aria-label` with counts).
- S2-5: `auth-gate.js` + `console-login.css` login; offline/global-error
  banners through the shared banner path; safe-area + keyboard viewport
  helper (`ui/viewport.js`, S2-6).

## C3 — Chat console (C3-12 done batch 16)
- C3-1/U9: `thinking-clamp.js` — clamped reasoning with More/Less, only
  the newest block open (cites C3-1, U9).
- C3-2/U8: composer is exactly one of idle/sending/running/stopping,
  derived from server state (`composerPhase`, `runtime-state.js`);
  returns to idle ≤1s on stop. Tests: `home-chat-stop.test.js`.
- C3-3/B5/G6-2: `ModelListBanner` said once per page with Retry
  (`settings-body.js`); provider save clears the model catalog cache
  (`control.js:370` `clearModelCatalogCache()` on provider/endpoint key
  save); per-layer rows inherit global until overridden.
  Tests: `model-catalog-refresh`, `provider-catalog`, `chat-model`.
- C3-5/B3/RT-23: Changes `{git:false}` + one-touch "Create repository"
  (`changes-view.js` NoRepository → `actions.initGit()`); `git_init`
  tool with approval (`git-init.test.js` 3/3).
- C3-7/RT-01/02: approval args validation before approval
  (`ActionNormalizer`, `approval-args.js`); plan-only mode explicit in
  composer (`plan-only-intent.test.js`).
- C3-8/U4/U7/RT-10/11/12/18: `run-outcome.js` — Resume (stopped) / Retry
  (failed, same payload) with contextual explanation; 80% budget warning
  + extension; sandbox notices; winddown summary; single status source.
  Tests: `ui.test.js` run-outcome scenarios, budget/extension tests.
- C3-4/6/9/10/11: palette, review, new-conversation, new-project,
  history — sheet-based via shared components, covered by
  `components.test.js` + `conversation-sheet` + baseline.

## W4 — Workspace (W4-6/7 done batches 15/17)
- W4-1/B8: terminal key bar scrolls without page overflow at 360px
  (F0-5 audit); runs under sandbox modes with readiness warnings.
- W4-2/3/4/5: files, console projects, processes, preview — store-driven
  views on run regions; covered by projects/persistence suites +
  baseline; C3-5 file review + snapshots path.

## M5 — Monitoring (M5-4 done batch 13)
- M5-1/RT-13: plan view tracks `plan:step_synced`/`plan:stale`
  (rt-findings tests). M5-2/U2: execution header sums agents+calls
  (`panels-controller.js`, cites U2). M5-3/B4: events view on the single
  event bus (no separate reconnect state; `queued-event` 4/4).
  M5-5/RT-17: usage per-run vs aggregate, reasoning + failure rows
  (`request-usage`, usage-conversation). M5-6/B6/U3: readable TB/PB
  units, degraded cause/impact/action (`home-dashboard` degraded test,
  sandbox badge). M5-7/B2: permission denial → toast + help, never a
  FAILED card (`conversations-controller.js:204-232`, cites B2).

## G6 — Settings (G6-1/3 done batches 4/14)
- G6-2/U5: one shared error banner + Retry; provider save invalidates
  model cache (no reload needed); agent→layer mapping visible.
- G6-4: skills routes + `skill:loaded/read` events (contracts green).
- G6-5/B9: agents in a sheet (Back/swipe/Escape/focus-trap from F0-3)
  + internal Back/Cancel + autofocus (`agents-controller.js`,
  `openAgentsModal` → `createSheet`); list/detail/form views.
- G6-6: English-only (Persian dropped per user directive 2026-12-09);
  locale-neutral timezone handling (`timezone.test.js`).

## B2/B3/B5/B9/B10/B11 — closed
B2 toast-not-card; B3 `{git:false}` + one-touch init (+`git-init` 3/3);
B5 single banner + Retry; B9 sheet Back/focus; B10 Jakarta+Mono
self-hosted, CSP `font-src 'self'`, no Vazirmatn per directive
(`styles/fonts.css`); B11 seed-once + idempotent (`widget-seed`).

## U-series — closed
U1/U10 locale-neutral timezone proof (`timezone.test.js`); U2 execution
sums; U3 degraded explains cause; U4 retry/same-payload; U5 cache
invalidation; U6/U11 tab-run testids (`tab-run` reachable in one tap);
U7 single status source; U8 idle-≤1s derivation; U9 thinking More/Less.

## §10 hygiene (this batch)
- Tracker-file status hygiene: section 3 + section 4 statuses updated to
  `done` for every item closed in batches 1–20 with evidence pointers
  (same commit as these reports).
- Evidence numbering: BC-BATCH13 (RT) + BC-BATCH14 (UI) continue the
  `docs/audit-evidence/` sequence; no gaps.
