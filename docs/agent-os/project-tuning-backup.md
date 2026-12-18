# Back up and restore selected project tunings

This offline preview backs up only the five non-secret settings allowed by exact-project configuration diagnostics: `AGENT_TEMPERATURE`, `AGENT_VERBOSE`, `KEEP_RECENT_EXCHANGES`, `MAX_ITERATIONS` and `MAX_PARALLEL_TOOLS`. It is separate from the catalog, validation queue and Notes backup, and from the owner Desktop layout backup.

The exporter needs the exact registered project ID. It never falls back to the current or default workspace. It reads that project's workspace and central profile files, with central values winning, and writes only typed values that are actually stated by those files. It does not write to either profile or use environment/session overrides as backup data. The artifact has a format version, the profile version, the source project ID, the allowed values, and a SHA-256 checksum. No workspace files, project paths, hooks, account credentials, global settings, tokens or arbitrary profile fields are included. It is not encrypted or signed. Keep it in a private directory.

Use the same data-home and workspace environment as the project registry. The command does not load an env file or run the agent. Stop other writers during export. The exporter rechecks the chosen project and profile bytes and refuses damaged, unsupported or changing data, but this is not a coordinated snapshot or a cross-store lock. A preexisting archive is never overwritten.

```sh
node bin/agent-os-project-backup.js export EXACT_PROJECT_ID /private/tunings.agent-os-project-settings.json
node bin/agent-os-project-backup.js verify /private/tunings.agent-os-project-settings.json
node bin/agent-os-project-backup.js restore /private/new-workspaces /private/tunings.agent-os-project-settings.json
```

The restore parent must already exist. The command allocates a new, private workspace below it, checks the archive and its allowed keys, verifies the staged file, and only then publishes `.agent/project.json`. It does not alter or register a current project. Inspect the new `restoredWorkspace` from the successful response and register it through the existing project flow if you want to use it. That project's selected values apply only when the existing project-file setting is enabled. No file tree, project permissions or trust status is restored. A directory left from an interrupted restore before publication has no active profile; do not register unfinished output. Use a private path and a fresh restore instead of cleaning up an old staged directory in place.

The local acceptance tests use temporary projects and a loopback Core. They check the exact two-layer values, excluded fields, no fallback to a default project, checksum failure, interruption before profile publication, and values applied only to the restored project when a fresh Core reads it. On Linux, run:

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/project-settings-backup.test.js
```

OPS-704 remains partial. The command does not back up the project registry, file content, complete product state or any secret store. A coordinated backup policy, writer quiescence for all stores, encryption where required, platform verification and full product recovery remain separate work.
