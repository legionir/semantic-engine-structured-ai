# App-owned read decision model

This is an **unmounted design component**, not an App capability in the current product catalog. No server, Worker, SDK, operator command or package calls it. The existing static service grant remains separate.

The only modeled operation is `os.storage.app.read`, with one bounded logical item label, not a host path. The decision checks an active launch against the same exact catalog instance, installation, project, lifecycle event, manifest digest and private root generation. The installed definition must declare the one operation, and the recorded decision must match the same launch and root. Missing, stale, revoked, disabled, unrelated and malformed inputs deny by default. A matching pending decision reports that fresh approval is needed, without doing anything. The diagnostic result has fixed codes and does not repeat the requested item or any internal identity.

The request and the trusted facts are separate. A matching structure does not authenticate its caller; this module does not issue a handle, create an approval or grant, read a directory, dispatch an App, or record a completed read. Never pass Web, App, Worker or Console-supplied authority objects in as trusted facts. Do not reuse operator permission or a mounted project's Storage client. A future adapter would authenticate the isolated launch and capture the non-overridable facts, require an audit write, then enforce a revocation fence through the contained file read. It would distinguish denied scope from authorized absence without revealing anything about a denied root.

Before any activation, prove the named disposable target's isolation: App-owned data only, no project or Core-secret access, no execution or network capability, enforced resource limits, no Core crash on App failure, and no stale handle after lifecycle change or revocation. The policy tests are synthetic and cannot certify an issuer, a filesystem implementation, a runtime sandbox, or platform support.

## Linux root reader, pending the disposable-guest run

`agent/os/native/app-root-read.c` implements the contained leaf-open primitive in the proposed broker. It is source only: no compiled helper, package entry, provider, installer, endpoint or privilege is added. It accepts an already verified private directory descriptor at FD 3 and a logical label. No caller-supplied host path or shell command reaches it. Linux `openat2` refuses symlinks and mount/device transitions without falling back to a less strict lookup. The helper uses a metadata-only handle before opening the selected regular inode through procfs, so it never opens a requested device or FIFO for reading. Owner-only mode, matching owner, a single link and a bounded stable read are required. Unsupported primitives or inappropriate inputs withhold bytes. The trusted transport must discard any partial stdout on timeout or nonzero exit and only surface authorized absence after its own policy and audit checks.

On the separately approved disposable Linux guest with the reviewed compiler and kernel, run the following from the exact clean candidate. This tests only the kernel-backed root reader against ordinary fixture directories; keep external networking disconnected. No app launch or host mount is part of this check.

```sh
bash ci/test-network.sh node ci/agent-os-app-root-fence.js FULL_SOURCE_SHA
```

The pass is limited to the reported kernel and architecture. The helper is not proof that the passed root belongs to an installed App, cannot stop a host writer, and cannot enforce revocation or protect Core from untrusted package code. Activation still requires least-privilege launch and mount custody, an authenticated launch issuer, read-result/revocation ordering, fail-closed audit and the separate process/resource containment suite. No equivalent Windows reader is implied.

## Unmounted broker release fence

`AppReadBroker` composes the policy with three trusted adapters: current transport context, read through an opaque reader handle, and durable audit. None is supplied by an App. An unrecognized context, invalid request, missing audit or pending approval does not start a read. The broker captures the exact launch/lifecycle/root facts, reader token and cancellation signal; it rechecks them after admission audit, after the bounded read and after release audit. Revocation or replacement during any wait withholds both bytes and any existence result. Denial and approval use fixed audit codes; audit does not copy credentials, path labels, content or private IDs. A `release-check` is preparation evidence, not proof the App received bytes.

The synthetic tests hold the actual async points open to verify revocation, root rotation and unavailable audit. They do not create an issuer, choose an OS launcher, manage the launched child's deadline, write a durable audit store, or deliver a reply. The real issuer must invalidate the old signal and synchronize lifecycle, grant, descriptor and transport changes with **last-mile delivery**, not publish later from an unrelated promise or cached approval. Nothing calls this broker in the shipped application.
