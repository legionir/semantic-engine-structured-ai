# BC batch 12 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Evidence-inventory batch (no code).

## §2 baseline refresh (tracker §2 + §10 hygiene)
- main = 555408a (#118). #59 merge bcb9461 and #60 merge 021844f are both
  ancestors of main (merge-base --is-ancestor = 0/0). CLOSED.
- #55 (cf9763b mobile-portrait-audit), #56 (27db984 mockup-redesign),
  #57 (d62b755 rt-remaining), #58 (4bec13f model-provider-cleanup-fac821),
  #59, #60, #61 (4ba5d32 model-provider) — ALL merged to main.
  #62 was merged into the provider branch (moot post-#61).
  No open provider branch remains (origin has no vibe/model-provider or
  cleanup branch). #61 "Open, Draft" state in tracker: STALE, corrected.
- #59 file map (27 files): PlanOnlyIntent (RT-02) PlanProgressSync
  (RT-13) WindDown (RT-12) WriteTools validation (RT-01) UsageRepository
  run filter (RT-17/M5-5) RunState roles (RT-16) projects API + LogEventMap.
- #60 file map: composer Retry/keyboard (C3-2) run-replay scenario
  run-outcome unified card (C3-8/RT-18) tokens.css + tokens.test (F0-1/B1)
  home-mobile/composition/controls/dialogs tweaks, pressable.
- Remaining §2 item: per-file acceptance re-verification is covered by
  batches 1-11 evidence; file-mapping above closes the "map every file"
  checkbox for #59/#60 at inventory level.

## M5/G6 scenario-coverage matrix (test/ui/scenarios, all green in ui 21/21)
- M5-1 Plan: plan-stale.js + run-replay.js present.
- M5-2 Execution: execution-card.js execution-subtitle.js present.
- M5-3 Events: events-log.js present (incl. run:budget_warning case).
- M5-5 Usage: usage-conversation.js usage-this-run.js present.
- M5-6 System: sandbox-notice.js (Server card badge) + health-chip.js.
- M5-7 Notifications: notifications-page.js present (B2: no chat card on
  permission denial — covered by assertion in scenario).
- RT-11: sandbox-notice.js. B4/S2-4: connection-state.js.
  C3-5/B3: changes-no-git.js. B8 key-bar: key-bar-tabs.js.
- G6-2 providers/layers: providers-layers.js (cache invalidation,
  layer-agent mapping). G6-4 skills: skills.js.
  G6 hub/modals: settings-and-modals.js. G6-5 agents: agents-page.js.
- Gaps (no dedicated scenario, recorded open): M5-4 Logs filtering/Clear
  +Undo; W4-6 Templates; W4-7 Schedules/New-Job contrast case; G6-3 MCP
  env-var no-raw-JSON form; C3-12 Discussion sheet; full 28-screen mockup
  gate (S2-2 reorder etc.).

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
