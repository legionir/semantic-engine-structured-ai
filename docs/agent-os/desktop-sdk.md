# Operator Desktop client v1

[`desktop/sdk.js`](../../web/public/desktop/sdk.js) and its adjacent [type declarations](../../web/public/desktop/sdk.d.ts) are for the trusted operator Desktop UI. They are not a package runtime or a grant. Imported from a package or untrusted page, these functions provide no new authority. The existing Core [HTTP contract](api.md) and authenticated session decide access on the server.

The shell interface at `OS.schemaVersion === 1` is:

| Method | Result and failure |
| --- | --- |
| `OS.app.cards(offset?, term?, signal?)` | Up to 50 projected cards, `nextOffset` or `null`, and whether Notes was enabled. An unavailable catalog has `catalogAvailable: false`; a successful empty result is separate. Installed cards have a text body; unavailable cards do not. Unsupported response versions or invalid pagination are rejected. |
| `OS.notes.read()` | The current note, its revision, and last update time in milliseconds, or `null` on the empty initial note. |
| `OS.notes.save(expectedRevision, text)` | Uses the existing compare-and-save endpoint and returns the saved note. A stale revision still yields the server's `OS_NOTES_CONFLICT` code. The client does not retry the write or create new permissions. |

The current manifest schema accepts `sdkVersion: 1` for declarative packages; this does not let those packages import the shell client or execute JavaScript. There is no `OS.files`, `OS.storage`, process method, or general app API in this preview. Host file operations remain separate from these interfaces. See [Package capability policy](capabilities.md) for the separate static capability broker.

Verify using the repository's locked dependencies and a local TypeScript compiler with ES2022 and DOM support:

```sh
AGENT_ENV_FILE=none bash ci/test-network.sh node --test test/agent-os/desktop-sdk.test.js
tsc --noEmit --strict --target es2022 --module es2022 --moduleResolution bundler \
  --lib es2022,dom test/agent-os/types/desktop-sdk.ts
```

The JavaScript test checks the surface and version against the checked-in manifests, checks client responses against the server schemas, and reads a registered card and writes a note on a disposable loopback Core. The type fixture checks the valid v1 methods and rejects calls outside the declared client. No new TypeScript dependency is installed by the package. APP-307 remains partial until the executable package runtime, broker-mediated Window and Storage calls, and third-party sample are available and verified.
