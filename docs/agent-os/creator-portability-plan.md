# Agent OS plan addendum: creator portability and marketplace

This addendum extends the submitted implementation plan. It does not change the original criteria, their status, or the native owner File Manager scope. This is separate from the installation backup (OPS-704), the internal package manager (APP-304), widget migration (WIDGET-502), and publishing Agent OS itself (OPS-703).

| ID | Priority | Depends on | Status |
| --- | --- | --- | --- |
| CREATOR-801 | P1, first | APP-301 and APP-302 for declarative packages; APP-304, APP-306 and scoped storage before executable artifacts or app-owned data | Partial: [local operator preview](portable-package.md). Creator-owned browser workflow is open. |
| CREATOR-802 | P2, after CREATOR-801 | The portable artifact contract, authenticated creator ownership, and an approved destination and publication policy | Open |

## CREATOR-801: Export and restore one app or widget

- A creator with verified ownership can select one app or widget, see what is included and omitted, and export a versioned portable backup without exporting other items or the installation.
- The importer reads a bounded artifact, checks compatibility, shows the exact contents and target before making changes, and handles a conflicting identity without replacing an existing entry. A fresh copy still needs its own review before running or obtaining access.
- The portable format excludes credentials, source-connection details, effective permissions, grants, approvals, session history, local paths and unrelated data. Declarations of requested capabilities, where supported, are metadata only and must pass independent destination approval. An import does not run code, connect to a source, or install dependencies.
- Verify exact round trips, damaged or incompatible artifacts, occupied destinations, no source/destination leakage, and separation across creator identities. Keep nonportable content visibly unsupported. Implement the bounded source-free declarative subset first; portable app code, linked widgets and app-owned data remain separate gates.

## CREATOR-802: Publish an app or widget to a marketplace

- Use the same reviewed portable artifact. Store creator ownership and version provenance separately from claims in an imported package. A private draft or preview never makes the package discoverable.
- Show the exact package, version, audience, and destination before an explicit, authorized publication action. Separate marketplace review/quarantine, published visibility, version updates, and withdrawal from local export and installation. Unlisted/private and discoverable states must not be confused.
- A published artifact never conveys local permission, access tokens, credentials or installation grants. Installation remains an independent review and acceptance step. Do not auto-run packages from the marketplace.
- Verify with synthetic artifacts and an isolated unpublished registry. Live ownership, moderation, reporting and withdrawal policy, and actual distribution service configuration require separate evidence and authorization. No artifact is published or deployed to verify this addendum.
