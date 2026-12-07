# Test layout

The Phase 29 test suite is organized by the boundary it protects. Test files
are executable Node scripts (there is intentionally no test runner dependency),
and each script keeps the historical `ok`/`FAIL` output and exit-code contract.

```text
test/
├── contracts/        public action, event, prompt, tool, API, persistence, discussion contracts
├── prompt/           prompt builder and request differential tests
├── runtime/          extracted runtime engine and legacy runtime regression suite
├── actions/          action parser unit tests
├── context/          context and archive regression tests
├── tools/            filesystem, process, project and tool-runtime tests
├── mcp/              standard MCP client tests
├── web/              web server regression and route-boundary tests
├── ui/               browser console tests
├── projects/         registry/API and project-run acceptance tests
├── discussion/       discussion engine and project transcript tests
├── persistence/      JSONL journal/eventstore and repository tests
├── hooks/            hook boundary and legacy hook regression tests
├── policy/           policy/approval boundary tests
├── events/           event boundary tests
├── application/      application lifecycle tests
├── cli/              CLI module unit tests
├── e2e/              full runtime, CLI and REPL acceptance tests
└── mvp/              multi-project MVP acceptance tests
```

The former root-level monolith suites were moved without changing their
assertions:

- `runtime.test.js` → `runtime/runtime.test.js`
- `tools.test.js` → `tools/tools.test.js`
- `hooks.test.js` → `hooks/legacy.test.js`
- `journal.test.js`, `eventstore.test.js` → `persistence/`
- `mcp.test.js` and generic MCP contract tests → `mcp/`
- `archive.test.js` → `context/archive.test.js`
- `project-run.test.js` → `projects/project-run.test.js`
- `e2e.test.js`, `cli.test.js`, `interactive.test.js` → `e2e/`

Suites that outgrew 1000 lines keep their runner (setup, helpers, summary)
and move `main()`'s tests verbatim, in order, into `<suite>-cases/NN-*.js`
modules that receive what they use through a `ctx` object; the runner still
prints the same lines and exits the same way. This applies to `runtime`,
`e2e`, `tools`, `mcp` (whose fixture servers live in `mcp-*-server.js`),
`web`, `p1/p11`, `mvp`, `runs/delegation-projects` and
`persistence/project-stores`. Run the runner, not a case file.
- `ui.test.js` → `ui/ui.test.js`
- `discussion.test.js` → `discussion/discussion.test.js`
- `web.test.js` → `web/web.test.js`

Every test file is listed once in `ci/test-groups.js` (a new file goes
there; `test/ci/test-groups.test.js` fails until it is). `npm test` runs
every non-integration group in order, each file in its own process
(`ci/run-tests.js`), and fails if a test changed a tracked file of the
checkout. `npm run test:<group>` runs one group; `test:contracts` executes
all public-boundary contract suites. A test that needs to edit a shipped
file (a registry catalogue, a prompt) edits a copy made by
`test/helpers/agent-copy.js`.

A test waits for a state, never for a guessed time: `test/helpers/wait-for.js`
polls a condition with a deadline, and `test/ci/fixed-waits.test.js` fails on
a bare sleep over 200 ms in `test/web` or `test/ui`. The nightly
`nightly-slow-git.yml` workflow runs the suite with every git call slowed.

`npm run lint` also runs two repository checks:

- `ci/check-file-size.js` — no source file over 500 lines unless it is in
  `ci/file-size-baseline.json`, and a listed file may only shrink
  (`--update` lowers the baseline after a split).
- `ci/check-architecture.js` — no load-time require cycle among
  `agent/runtime`, `agent/policy`, `agent/prompt` and `agent/mcp`;
  `web/server` reaches `agent/` only through the lazy facade
  `agent/index.js`; the in-function require count stays within its budget;
  every export is used somewhere (or allowlisted with a reason in
  `ci/architecture-allowlist.json`); legacy identifiers stay in the
  migration modules.
