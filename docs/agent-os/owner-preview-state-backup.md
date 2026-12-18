# Encrypted owner preview backup (Linux)

This offline operator command backs up exactly two already saved records together: the private owner Desktop layout and the operator Notes record. It takes both existing writer locks when reading the snapshot. If a writer holds a lock, wait and retry. If a stopped process left a lock, follow the [lock runbook](../contracts/run-lifecycle.md#leftover-project-run-lock). These locks coordinate cooperating store writers on this local filesystem, not other hosts or manual edits.

Use absolute paths to existing, non-symlink private directories owned by the local Linux account: the configured data home, the Notes catalog directory, an archive directory and a dedicated restore parent. Do not pass a running service's data home as the restore parent. Use a separate random 32-byte key from an approved local secret store. In the example, `private_key_file` is an existing owner-only file containing exactly those raw bytes, not a passphrase or hex string. Keep the key separate from the archive. Do not put it in a command argument, an environment variable or a log. Losing the key makes the archive unreadable.

```sh
archive="$backup_dir/owner.agent-os-owner-state.aosenc"
node bin/agent-os-owner-backup.js export-state "$data_home" "$catalog_directory" "$archive" --key-stdin < "$private_key_file"
node bin/agent-os-owner-backup.js verify-state "$archive" --key-stdin < "$private_key_file"
node bin/agent-os-owner-backup.js restore-state "$private_restore_parent" "$archive" --expect-sha256 "$reviewed_checksum" --key-stdin < "$private_key_file"
```

- `export-state` verifies the archive before publishing and never replaces an existing file. The `.aosenc` file uses authenticated AES-256-GCM with a fresh salt and nonce and a format-specific HKDF context. Treat the archive as private even though it is encrypted.
- `verify-state` authenticates the archive and prints its format, encrypted-file checksum and included schema versions and revisions. It does not print the records. Use the verified `checksum` as `reviewed_checksum` for the exact copy you intend to restore. This proves that copy authenticated under your supplied key, not who created it.
- `restore-state` authenticates the archive, checks the reviewed checksum, and verifies both staged records before exposing a fresh `restored` directory. The output gives the new `dataHome` and `catalogDirectory`. The original stores are not changed; the new tree is not activated or merged into any service. If restore is interrupted, keep the originals and run it again. An unfinished `.staged` directory may hold private plaintext. Never use it as a restored store; remove it under your private data-handling procedure after confirming the process has stopped.

Automatic Desktop restore is off in the archived and restored copy, even if it was on in the source. A fresh qualifying password session is still needed to read the owner layout. Saved project and package references do not grant access. Notes remain behind the existing operator gate. Neither credentials nor access controls, browser sessions or drafts, installed packages or policy, validation tasks, projects or settings are included. Free-form Notes and layout labels may themselves contain sensitive content. Keep both restored files private. This is not a full installation backup or a key custody policy, and does not establish power-loss recovery, network filesystem behavior or Windows support.
