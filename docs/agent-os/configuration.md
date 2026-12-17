# Project and session configuration

For eligible settings, resolution is **System default → Global → Project → Session**. The last valid layer wins. Global first reads the service environment, then its durable Console override in `settings-overrides.json`. The Global view continues to use `default`, `environment`, or `override` as its source. It does not show the opened project's effective values as Global.

## Inspect the effective values

Run the read-only command as the existing local operator, in the same environment and data home as Core. It uses the same installation environment file behavior as the existing CLI. It does not start Core, change settings, write visit metadata, or make a provider request.

```sh
node bin/agent-os-config.js
node bin/agent-os-config.js --project prj-example
node bin/agent-os-config.js --project prj-example --temperature 0.4 --iterations 35
```

Replace `prj-example` with the exact registered ID. Without `--project`, you see System/Global settings only, plus any temporary flags you supplied to this inspection. An unknown ID is an error; it cannot fall back to the workspace you ran the command from. Inspection flags apply to this report only. The fixed JSON rows include `key`, `value`, `layer` (`system`, `global`, `project`, or `session`), and `source` (the concrete layer, or `environment`/`override` for Global). The command only reports `AGENT_TEMPERATURE`, `AGENT_VERBOSE`, `KEEP_RECENT_EXCHANGES`, `MAX_ITERATIONS`, and `MAX_PARALLEL_TOOLS`. It does not accept arbitrary keys or report raw inputs, secrets, credentials, paths, or an entire project profile. The Desktop Settings panel inside a Project Workspace reads the same five keys for the exact registered project under the existing Console admin check. It uses the current Core invocation, not flags from this separate inspection process. See [`configuration-summary`](api.md#exact-project-views). The System pane remains separate and retains its three Global diagnostics.

## Run with project or temporary tuning

- A registered project's work reads its own workspace `project.json` floor under `.agent/` (or the existing laid-out project's `agent/` area), then its own central profile if present. The central value wins per key. These are the existing operator workspace files. A registered run or delegated project context uses only the five tunings above unless it is the exact workspace opened by the existing legacy entry point. Opening a legacy workspace still applies its screened settings for that workspace, without writing to the durable Global file. Switching projects doesn't reuse another project's values.
- Use the existing `--quiet`, `--temperature`, `--timeout`, `--max-iterations`, and `--max-agents` flags on `bin/agent.js` for temporary invocation tuning. These flags win over eligible saved project and Global values, and no new invocation tuning is persisted to either layer. The existing CLI model selection still follows its separate model precedence. No new browser Session settings control or new grant is added.
- The legacy Console's existing admin Global edit still writes Global and mirrors eligible tuning changes to the legacy project it had opened at the time of the edit. This compatibility behavior is one-way: the project read never writes to Global. It is not an exact-project write API. The separate Project Settings handoff in Desktop continues to edit the existing Console project record.
- Security policy, credentials, endpoints, deployment controls and paths are not Project or Session tuning. Historical operator-owned flags for credentials, policy or server startup still use their existing operator entry point, outside this resolver's tuning scope. Existing workspace trust gates still apply to legacy hook/MCP switches; this feature does not make either configurable in independently scoped project runs or local diagnostics. No file contents can grant a tool, alter sandbox policy, select another endpoint, or read a secret through this interface.

## Troubleshoot without showing raw values

If a report is unexpected, check that the shell and Core have the same environment and data home and that the exact registered project ID was selected. `PROJECT_FILE_ENABLED=false` disables the Project layer. Inspect the project's floor and its central profile separately. Missing or unreadable profiles fall back to available earlier sources. Exact-project reads ignore non-regular profiles and profiles over 1 MiB. An invalid chosen project value is ignored, not applied or printed. An invalid Global value can be reported as `invalid` without echoing the raw input. Compare with a run without Session flags before editing stored settings.

If an older build had already copied a project value into Global, it remains an ordinary saved Global entry with no record of its original ownership. This change neither guesses which entries were copied nor silently deletes them. Compare the current Global report and intended deployment configuration, then use the existing operator reset for only the entry you identify. Keep project files and the Global settings file backed up separately. The [persistence tests](../../test/agent-os/scoped-configuration.test.js) use disposable stores and verify the precedence matrix, concurrent project runs, legacy compatibility and non-disclosure.
