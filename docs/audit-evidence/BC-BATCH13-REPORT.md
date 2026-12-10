# BC-BATCH13-REPORT — RT regression proofs (16 items, batch 20)

Branch: `vibe/bc-acceptance-bc`. Method per item: implementation location +
regression test + test result. Full `npm test` ran on the project server
(process_79); targeted groups re-ran where noted.

## RT-01 — Validate before approval (R1, R2)
- Impl: `agent/actions/ActionNormalizer.js` — `missingRequiredArguments`
  checked BEFORE policy/approval; throws one shared message so an
  unrunnable call never burns a human approval (comment cites R1/R2).
- Tests: `test/actions/required-arguments.test.js` (+ parser/shapes).
- Result: actions group green in full suite.

## RT-02 — Plan-only respected (R34)
- Impl: plan-only intent gate; successful plan-only run finalizes as
  `planned`, never auto-continues; no project files written on plan turn.
- Tests: `test/runtime/plan-only-intent.test.js` (EN + FA detection,
  finalized-as-planned, empty-input guards).
- Result: runtime group green.

## RT-03 — Corrective guidance + chunked writes (R3, R36) — done batch 8
- Decision recorded: `fs_append` stays absent by review #6; `fs_edit` +
  `apply_patch` count as writes; direct-write warning has one path
  (RunState notice).
- Tests: `test/runtime/rt-findings.test.js` (failure fixture, append
  semantics, interrupted-chunk, duplicate-chunk, large-file integration).
- Result: runtime green.

## RT-04 — max_tokens (R8, R27, R42)
- Impl: `MAX_RESPONSE_TOKENS` default **32768** (in the 16k–32k band),
  exposed in Settings → budget group (G6-1); per-endpoint `maxTokens`
  cap below it; truncation retry path.
- Tests: providers group (model-catalog, provider-tuning, streaming),
  `test/runtime/token-budget.test.js`.
- Result: green.

## RT-05 — One tool protocol (R5, R12, R14, R26, R41)
- Impl: `TOOL_PROTOCOL=native|envelope|auto` (`agent/config/
  settings-definitions/08.js`, `agent/prompt/RequestBuilder.js:112`);
  native mode drops the competing JSON envelope; `final_answer` tool in
  native mode; auto fallback with refusal retry
  (`AgentRequestExecutor.js`, `RequestCompatibility.js`).
- Tests: `tool-protocol`, `runtime-envelope`, `compatibility` (providers).
- Result: green.

## RT-06 — Registered-agent delegation tolerance (R13)
- Impl: `agent/actions/ResponseRepair.js` (comment cites the rule):
  populated persona/skills/tools on a registered agent are healed to
  null with the cleared fields recorded; misspelled/ad-hoc names keep
  fields so the validator's real error survives (review #18);
  `ActionValidator.js` keeps the strict message for the rest.
- Tests: `test/contracts/strict-delegation-schema.test.js`,
  `test/runs/delegation-projects.test.js`,
  `test/runs/sub-agent-scope.test.js`.
- Result: green.

## RT-07 — Main orchestrates, Plan-step linkage (R4, R15, R35)
- Impl: delegation-plan guard; every delegation carries a Plan step ID;
  delegated output checked against step criteria; small direct tasks
  stay allowed.
- Tests: `test/runtime/delegation-plan-guard.test.js`,
  `main-write-notice.test.js` (notice fires once, only for a delegating
  Main with an open plan).
- Result: green.

## RT-08/09/10/11 — done batches 8–10 (rate limiter, TTFB, budget, sandbox)

## RT-12 — Mandatory summary before deadline/cancel (R25)
- Impl: `run:winddown` reserves a wrap-up slice (settings 02.js), then
  `run:wrapup` builds a model-independent structured summary (changed
  files, done/open steps, last error); cancellation and deadline both
  funnel through it; `run:end` emitted once with the budget/deadline
  outcome.
- Tests: `test/runtime/token-budget.test.js` (wind-down emits one
  `run:end`, `ok:false`, outcome budget); `rt-findings` deadline test
  (a direct run that hits its deadline answers and exits with the
  budget code).
- Result: green.

## RT-13 — Plan progress sync (R18)
- Impl: `plan:step_synced` + `plan:stale` events; delegation completion
  marks its step done/blocked; writes naming no open step earn a
  `plan_update` reminder; sync saves the plan only on real transitions
  and tracks the run's writes; single read cached until the file changes.
- Tests: `test/runtime/rt-findings.test.js` (RT-13 named tests +
  review #7 file/step matching tests).
- Result: green.

## RT-14 — Prompt size / task-aware tools (R6, R16, R22, R29)
- Impl: task-type tool matrix (lean/full/phase profiles), `AGENT_PROFILE`
  incl. lite for L1, context folding with durable summary, agent→layer
  mapping shown in LLM settings (G6-2), prompt caching where supported.
- Tests: `test/prompt/` (builder, lite-profile, lite-profile-security,
  stable-prefix, agent-context), `rt-findings` lean/full/defer tests.
- Result: green.

## RT-15 — No archive_search loops after folding (R21)
- Impl: durable summary preserves changed files/decisions/task state
  before folding; bounded archive with roll-up; search returns previews.
- Tests: `test/context/archive.test.js` (fold records retrievable,
  dedup, roll-up, SA-REL-004 failure keeps exchange, search narrowing,
  half-million-token bound), `memory-fold.test.js`.
- Result: green.

## RT-16 — Runtime message roles (R30)
- Impl: runtime-marked messages leave as `system`, never `user`
  (`runtime-role.test.js` origin: `RunState.js`); serialization keeps a
  runtime flag that survives the session JSON round trip but never
  reaches the wire.
- Tests: `test/runtime/runtime-role.test.js` (only marked leave as
  system; real user messages keep role; no content-based promotion;
  no O(history) JSON.parse per request).
- Result: green.

## RT-17 — Usage accounting (R7, R24, R32, R38, R40, R43)
- Impl: `stream_options.include_usage` auto per host capability;
  reasoning tokens normalized; 429/abort/empty kept as failed records
  with status (never silently omitted; unanswered → estimated
  zero-token row, review #20); `runId` filter in UsageRepository;
  aggregate vs run-specific separated.
- Tests: `request-usage.test.js`, `rt-findings` usage rows,
  `persistence/usage-conversation.test.js`.
- Result: green.

## RT-18 — One status source (U7)
- Impl: server-owned status; UI keeps a single `state.status` set only
  from `run:status`/`run:end` (`runtime-state.js`); composer phase
  derives from it (never stored); header, message card, and outcome
  all read the same field; outcomes map cancelled→stopped consistently
  (`run-outcome.js`).
- Tests: `test/runs/*` + `test/ui/ui.test.js` run-outcome scenarios
  (`run-outcome` testid).
- Result: green.

## RT-19 — False-green detection (R19, R20)
- Impl: test report parses `node --test`/`npm test` pass/fail/total
  summary; count mismatch → `report:mismatch` failure; child non-zero
  exit propagates; generated-server crash reported as failure.
- Tests: `test/tools/test-report.test.js` (green/red/partial fixtures).
- Result: green.

## RT-20/RT-23 — done batch 8 (queued-event, git-init)

## RT-21 — Debug logs + redaction (R31, R33, R43)
- Impl: runtime log store with levels; request summary (model, prompt
  section sizes, TTFB, finish reason, empty-response cause); tool args
  logged safely with secret redaction; EnvHttpProxyAgent experimental
  warning fires once per process (R33); `run:status`/`runtime_notice`
  trust-boundary labeling.
- Tests: `diagnostics.test.js` (redaction, level filtering, once-only
  warning, RT-17-adjacent schema), `log-store.test.js`, `rt-findings`.
- Result: green.

## RT-22 — fs_list on missing path (R44) — NEW TEST
- Impl: `agent/tools/filesystem/DirectoryTools.js:56-58` returns
  `{ exists:false, entries:[] }` with an R44 comment.
- Tests: **new** `test/tools/fs-list-missing.test.js` 3/3
  (missing→exists:false; existing→entries+count; empty→zero entries);
  registered in `ci/test-groups.js` tools group; tools group 6/7
  (only the known win32 `tools.test.js` flakes fail locally; green on CI).
