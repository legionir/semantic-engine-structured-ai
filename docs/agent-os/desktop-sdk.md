# Operator Desktop client v1

[`desktop/sdk.js`](../../web/public/desktop/sdk.js) and its adjacent [type declarations](../../web/public/desktop/sdk.d.ts) are for the trusted operator Desktop UI. They are not a package runtime or a grant. Imported from a package or untrusted page, these functions provide no new authority. The existing Core [HTTP contract](api.md) and authenticated session decide access on the server.

The shell interface at `OS.schemaVersion === 1` is:

| Method | Result and failure |
| --- | --- |
| `OS.app.cards(offset?, term?, signal?)` | Up to 50 projected cards, `nextOffset` or `null`, and whether Notes was enabled. An unavailable catalog has `catalogAvailable: false`; a successful empty result is separate. Installed cards have a text body; unavailable cards do not. Unsupported response versions or invalid pagination are rejected. |
| `OS.notes.read()` | The current note, its revision, and last update time in milliseconds, or `null` on the empty initial note. |
| `OS.storage.project(projectId)` | Explicitly binds `list(path?, signal?)`, `previewText(path, signal?)` and `readBytes(path, limit, signal?)` to one existing project. No default project, no writes, and no filesystem root in the returned listing. The browser verifies the requested listing/preview path, projects regular file and directory rows, and independently caps binary responses at the requested size (at most 4 MiB). HTTP 401/403 and 404 produce `STORAGE_FORBIDDEN` and `STORAGE_NOT_FOUND`. An oversized byte download produces `STORAGE_TOO_LARGE`; malformed or incomplete responses remain unavailable. |
| `OS.storage.app.notes(signal?)` | One fixed logical `Notes.txt` document with its revision and saved UTF-8 text, through the existing Notes read authorization and enable flag. No path, application ID, arbitrary storage root or writes. |
| `OS.notes.save(expectedRevision, text)` | Uses the existing compare-and-save endpoint and returns the saved note. A stale revision still yields the server's `OS_NOTES_CONFLICT` code. The client does not retry the write or create new permissions. |

The current manifest schema accepts `sdkVersion: 1` for declarative packages; this does not let those packages import the shell client or execute JavaScript. The project Storage methods reuse the existing Console file routes and require the existing Console admin authorization and File Manager feature setting. The fixed Notes App Storage projection is neither storage for other apps nor an access grant. The SDK has no host access, process method, or general package API. The separate Linux owner window does not call this SDK. See [Package capability policy](capabilities.md) for the separate static capability broker.

Verify using the repository's locked dependencies and a local TypeScript compiler with ES2022 and DOM support:

## Previewing or copying a listed project file

The trusted Desktop client asks the existing exact-project Console list for `view=desktop-listed`. Each ordinary file entry can include an opaque `revision` for its currently listed project, relative path, and disk metadata. The File Manager passes that revision to `previewText(path, signal, revision)` for text, or `readBytes(path, limit, signal, revision)` for image and media previews and explicitly prepared downloads. The guarded server read checks that same revision before and after reading at most 4 MiB and returns no file bytes if it no longer matches. The revision compares the exact listed disk metadata; it is not a content hash or authorization credential. An in-place rewrite that preserves the reported inode, size and timestamp fields can go undetected, including on a filesystem with coarse timestamp resolution. Atomic replacement and changes that alter the recorded metadata are detected. The existing Console admin/feature gates and legacy Console download behavior do not change. This is a bounded snapshot of one checked file, not a lock on other writers or a guarantee that a previously prepared copy stays current.

If a selected file changes, the File Manager offers **Refresh folder** and asks for a fresh selection. It does not automatically fetch a newer revision or switch projects. Preparing a copy still requires a separate **Save file copy** click. A project switch, file change of selection, or close clears the prepared in-memory copy. The text path preserves strict UTF-8 and the smaller of the Console limit and 256 KiB. When a text preview succeeds, it returns `textSha256` for the exact bytes it read, including any byte order mark, line endings and content clipped on screen. A prepared copy uses `readBytes(path, limit, signal, revision, textSha256)` so the existing authorized read refuses changed bytes even if the listed metadata still matches. There is no scan of a folder to hash its files. Where no text preview is available, or for non-text files, preparation still uses the listed metadata check. Existing media caps and the scope do not change. Other SDK consumers that omit the optional revision retain the legacy read behavior.

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/desktop-sdk.test.js test/agent-os/project-storage.test.js
tsc --noEmit --strict --target es2022 --module es2022 --moduleResolution bundler \
  --lib es2022,dom test/agent-os/types/desktop-sdk.ts
```

The JavaScript test checks the surface and version against the checked-in manifests, checks client responses against the server schemas, and reads a registered card and writes a note on a disposable loopback Core. The type fixture checks the valid v1 methods and rejects calls outside the declared client. The Storage fixture checks exact binding, no fallback, error distinctions and independent byte limits. No new TypeScript dependency is installed by the package. APP-307 remains partial until the executable package runtime, broker-mediated Window and Storage calls, and third-party sample are available and verified.
