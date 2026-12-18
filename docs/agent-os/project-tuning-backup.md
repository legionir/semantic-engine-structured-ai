# Back up and restore selected project tunings

This offline preview backs up only the five non-secret settings allowed by exact-project configuration diagnostics: `AGENT_TEMPERATURE`, `AGENT_VERBOSE`, `KEEP_RECENT_EXCHANGES`, `MAX_ITERATIONS` and `MAX_PARALLEL_TOOLS`. It is separate from the catalog, validation queue and Notes backup, and from the owner Desktop layout backup.

The exporter needs the exact registered project ID. It never falls back to the current or default workspace. It reads that project's workspace and central profile files, with central values winning, and writes only typed values that are actually stated by those files. It does not write to either profile or use environment/session overrides as backup data. The artifact has a format version, the profile version, the source project ID, the allowed values, and a SHA-256 checksum. No workspace files, project paths, hooks, account credentials, global settings, tokens or arbitrary profile fields are included. That JSON artifact is not encrypted or signed. Keep it in a private directory, or use the separate encrypted format below.

Use the same data-home and workspace environment as the project registry. The command does not load an env file or run the agent. Stop other writers during export. The exporter rechecks the chosen project and profile bytes and refuses damaged, unsupported or changing data, but this is not a coordinated snapshot or a cross-store lock. A preexisting archive is never overwritten.

```sh
node bin/agent-os-project-backup.js export EXACT_PROJECT_ID /private/tunings.agent-os-project-settings.json
node bin/agent-os-project-backup.js verify /private/tunings.agent-os-project-settings.json
node bin/agent-os-project-backup.js restore /private/new-workspaces /private/tunings.agent-os-project-settings.json --expect-file-sha256 FILE_SHA256
```

Use the `fileSha256` value from `verify` for `FILE_SHA256`, not the payload `checksum`. The optional check refuses different bytes before creating the restore directory, even if the replacement is itself valid. It does not authenticate who created the archive. The restore parent must already exist. The command allocates a new, private workspace below it, checks the archive and its allowed keys, verifies the staged file, and only then publishes `.agent/project.json`. It does not alter or register a current project. Inspect the new `restoredWorkspace` from the successful response and register it through the existing project flow if you want to use it. That project's selected values apply only when the existing project-file setting is enabled. No file tree, project permissions or trust status is restored. A directory left from an interrupted restore before publication has no active profile; do not register unfinished output. Use a private path and a fresh restore instead of cleaning up an old staged directory in place.

## Optional encrypted project tuning backup (Linux)

This variant covers the same five allowlisted project tunings and no additional data. It uses a separate `.agent-os-project-settings.aosenc` format with AES-256-GCM, a per-backup HKDF-SHA-256 key derivation and random salt and nonce. The public header identifies the encrypted format only. The source project ID and tuning names and values are encrypted; the encrypted file's size is visible. The built-in commands do not produce a plaintext intermediate archive.

Supply exactly 32 random **binary** bytes from a separate, owner-controlled key source to standard input; the producer must then close the stream. A passphrase, a hex or base64 string, or an extra newline will not work. Use an existing approved key store or protected key source; the tool does not create, store, recover or transmit a key. Do not type it into the terminal, put it in arguments, environment variables or logs, or store it beside the backup. Use the same key to verify and restore. Without that key there is no recovery path. Do not enable shell tracing while connecting the key provider. The example `KEY_FILE` is a path to an already provisioned, protected key source, not the key itself.

```sh
node bin/agent-os-project-backup.js export-sealed EXACT_PROJECT_ID /private/tunings.agent-os-project-settings.aosenc --key-stdin < "$KEY_FILE"
node bin/agent-os-project-backup.js verify-sealed /private/tunings.agent-os-project-settings.aosenc --key-stdin < "$KEY_FILE"
node bin/agent-os-project-backup.js restore-sealed /private/new-workspaces /private/tunings.agent-os-project-settings.aosenc --expect-sha256 VERIFIED_CHECKSUM --key-stdin < "$KEY_FILE"
```

Use existing private owner-controlled directories (normally mode `0700`), without symlinks in the selected path; keep their parents under trusted control. The encrypted file is created with mode `0600` and cannot replace an existing file. `verify-sealed` authenticates before decoding the archive, and returns the source project ID, setting count, and checksum of the exact **ciphertext file**. Review that result before restoring. Restore checks the supplied checksum again and publishes the allowlisted settings only to a new workspace. A wrong key, changed bytes, an unrecognized schema, a different verified file, or an unsafe destination leaves existing projects and profiles unchanged. The restored profile is ordinary local configuration, not encrypted at rest. An interrupted prepublication restore can leave a private plaintext staged file containing only those tunings, but no active profile, as with the JSON workflow. Use a fresh restore and keep the interrupted folder private. This feature has Linux fixture evidence, not a Windows or whole-installation encryption claim.

The local acceptance tests use temporary projects and a loopback Core. They check the exact two-layer values, excluded fields, no fallback to a default project, checksum failure, interruption before profile publication, and values applied only to the restored project when a fresh Core reads it. On Linux, run:

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/project-settings-backup.test.js
```

OPS-704 remains partial. The command does not back up the project registry, file content, complete product state or any secret store. A coordinated backup policy, writer quiescence for all stores, encryption and key policy for other stores, platform verification and full product recovery remain separate work.
