# Agent OS plan addendum: creator portability and marketplace

This addendum extends the submitted implementation plan. It does not change the original criteria, their status, or the native owner File Manager scope. This is separate from the installation backup (OPS-704), the internal package manager (APP-304), widget migration (WIDGET-502), and publishing Agent OS itself (OPS-703).

| ID | Priority | Depends on | Status |
| --- | --- | --- | --- |
| CREATOR-801 | P1, first | APP-301 and APP-302 for declarative packages; APP-304, APP-306 and scoped storage before executable artifacts or app-owned data | Partial: [browser file-only and extracted-package-verified local operator workflows, including optional Linux encryption](portable-package.md), plus an unwired [private creator draft backend](creator-draft-boundary.md) verified with signed fixture identities. An unwired [installed ownership fixture](creator-installed-boundary.md) checks exact revisions with separately signed private synthetic assignment snapshots. A separate opt-in fixture checkpoint refuses replays of an older signed assignment after an observed withdrawal across service re-initialization and does not reopen an observed expired assignment on a backwards clock. Live identity, production enrollment and rollback policy, and product access are open. |
| CREATOR-802 | P2, after CREATOR-801 | The portable artifact contract, authenticated creator ownership, and an approved destination and publication policy | Open |

## CREATOR-801: Export and restore one app or widget

- A creator with verified ownership can select one app or widget, see what is included and omitted, and export a versioned portable backup without exporting other items or the installation.
- The importer reads a bounded artifact, checks compatibility, shows the exact contents and target before making changes, and handles a conflicting identity without replacing an existing entry. A fresh copy still needs its own review before running or obtaining access.
- The portable format excludes credentials, source-connection details, effective permissions, grants, approvals, session history, local paths and unrelated data. Declarations of requested capabilities, where supported, are metadata only and must pass independent destination approval. An import does not run code, connect to a source, or install dependencies.
- Verify exact round trips, damaged or incompatible artifacts, occupied destinations, no source/destination leakage, and separation across creator identities. Keep nonportable content visibly unsupported. Implement the bounded source-free declarative subset first; portable app code, linked widgets and app-owned data remain separate gates.

## CREATOR-802: Publish an app or widget to a marketplace

The [private GitHub PR catalog proposal](creator-marketplace-proposal.md) compares a separate repository with a branch. It is design preparation only; it does not change the readiness, creator-ownership, or publication gates below.

- Use the same reviewed portable artifact. Store creator ownership and version provenance separately from claims in an imported package. A private draft or preview never makes the package discoverable.
- Show the exact package, version, audience, and destination before an explicit, authorized publication action. Separate marketplace review/quarantine, published visibility, version updates, and withdrawal from local export and installation. Unlisted/private and discoverable states must not be confused.
- A published artifact never conveys local permission, access tokens, credentials or installation grants. Installation remains an independent review and acceptance step. Do not auto-run packages from the marketplace.
- Verify with synthetic artifacts and an isolated unpublished registry. Live ownership, moderation, reporting and withdrawal policy, and actual distribution service configuration require separate evidence and authorization. No artifact is published or deployed to verify this addendum.

## Local preview versus product ownership

A person who already holds a supported static file can back it up on-device and restore it to a standalone manifest, with a separately reviewed alternate ID if desired. This is a usable local workflow with no server-side creator identity, product inventory, install or publication. A host operator can separately review and restore a disabled catalog entry under the existing operator boundary. Neither workflow satisfies creator ownership or product restore into a creator's inventory.

To enable that product workflow, the target deployment must name its trusted issuer and stable subject mapping, and authorize the rule that writes a new ownership record at create/restore. It must separately determine how an operator verifies and assigns legacy items or reassigns and withdraws ownership. The private fixtures below provide an owner-filtered installed selection list and independently reviewed export and restore to a private draft through a replaceable, unmounted verified-session interface. They validate the isolated rules, not those deployment facts. Do not mount creator selection or restore behind the existing admin/project tokens while any of those prerequisites are missing. Code execution and marketplace publication remain out of scope even after private static restore is enabled.

## Creator identity is a release requirement

Existing Console credentials authorize administration or a project scope. They do not name a stable creator, and a package does not own itself. A password-only single-owner installation is not a multi-user identity provider. Do not derive ownership from a token string, project permission, package ID, local file, manifest author field, or who currently has an admin tab open.

The installed-item feature needs a verified principal supplied by the deployment's identity boundary and an explicit ownership record written by the server when a creator creates an item. An import creates a new private item under the verified destination creator; it does not inherit the source subject or permissions. Legacy items without proven ownership stay unassigned until explicitly assigned by the authorized operator. Authorize the record before inspecting or returning its contents, and keep denied/missing behavior from disclosing another creator's inventory. Tests must cover two real isolated creator principals, session expiry, reassignment and resubmission races. Marketplace drafts can depend on those same records; a submitted artifact or its checksum is never proof of ownership.

The [private draft backend](creator-draft-boundary.md) verifies these boundaries for a separate, non-installed store with synthetic subjects. It binds restore reviews to the exact archive bytes as well as the selected target, uses expiring one-use reviews, and supports a distinct reviewed restore ID when an existing private draft occupies the source ID. It does not assign legacy entries, reassign ownership, grant installed inventory access, or provide production login. A separate [unwired installed backup fixture](creator-installed-boundary.md) checks one exact installed revision against an expiring, separately signed synthetic assignment, without inferring ownership or transferring it in a backup. The expiry and optional replay checks are not a production enrollment or rollback policy.
