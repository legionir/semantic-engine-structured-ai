# BC batch 14 report (no fa/RTL) — 2026-12-09
Branch: vibe/bc-acceptance-bc. Small-gap batch.

## G6-3 MCP connection form — verified + locked
- web/public/app/mcp-view.js connect form: env accepts a JSON object OR
  plain KEY=VALUE lines (# comments allowed); placeholder documents both
  plus vault refs; parseEnvInput() implements it; secrets tab keeps API
  keys in the vault (never in UI).
- New test/ui/mcp-env.test.js 5/5 (registered in ui group): KEY=VALUE,
  comments/blanks, JSON object, vault-reference passthrough, empty input.
- test/ci/test-groups.test.js 5/5 with the new file registered.
- Note: an earlier file-creation attempt landed in the wrong workspace
  (editor scratch, not the project); removed there, created on the
  project instead. No stray files remain.

## Still blocked (unchanged)
- §7 replays: no provider keys. S2-2 reorder: mockup gate. Q7-7: device.
- Q7-5: lighthouse env-blocked.
## Open next
- W4-6 Templates, W4-7 Schedules, C3-12 Discussion, 28 mockups,
  11.5px/44px mockup-gated triage.
