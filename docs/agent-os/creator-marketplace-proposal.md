# Proposal: a PR-reviewed GitHub catalog for Agent OS

**Private design draft | December 18, 2026 | CREATOR-802 remains open**

## Recommendation

Use a separate, initially empty catalog repository rather than a branch of the Agent OS code repository. If open community submission is approved, make the catalog public and accept pull requests from contributor forks. Contributors push to their own forks, not to the catalog. A maintainer reviews the proposed item and explicitly merges it into the protected catalog branch. A merge lists the item; it does not install, enable, or run it anywhere. No repository, pull request, listing or GitHub setting has been created or changed for this proposal.

| Option | Tradeoff |
| --- | --- |
| Separate public catalog, after approval | Open intake via forks and pull requests. Keeps the product repo, its history, credentials and automation separate. Submissions and forks are visible before review. Recommended for an open marketplace. |
| Separate private pilot, after approval | Only invited participants can use it, subject to the repository and organization fork policy. Suitable for a closed pilot, not open community intake. An offline fixture can test the same initial flow without creating a repo. |
| A branch in the product repository | Less setup, but shares the repository's visibility and important policy surfaces. It does not separate the catalog from product history, authorized writers or existing automation. Not recommended. |

## What v1 accepts

- One existing Agent OS portable v1 JSON envelope per submission: a source-free text card or text widget. Use the existing bounded codec and verify its internal checksum. No new artifact format, runtime or dependency installer.
- Reject executable content, additional files in an entry, permissions, source connections, credentials, grants, app data, downloads, external asset references and unsupported definitions. Review the actual static text for accidental private material; the format cannot determine whether text is safe to share.
- Require a clear rights-to-submit statement and a catalog license policy before inviting real submissions. A GitHub username or PR identifies the submitting account for attribution and review history; it is not proof of package authorship, a link to a private draft, or Agent OS creator ownership. Treat requests to update a listing under a different submitter as unresolved until a maintainer verifies authority under an approved policy.

## Proposed repository layout and review

| Path | Purpose and proposed write boundary |
| --- | --- |
| `entries/<catalog-id>/<version>/package.json` | Exact reviewed portable artifact, one file per version. Do not overwrite or reissue a published ID/version with different bytes. |
| `catalog.json` | Curated index: catalog ID, artifact path, package ID, version, type, display name and SHA-256 of the exact artifact bytes. The maintainer verifies the index against the final proposed files. Clients, if approved later, read only the approved index, never raw PRs or arbitrary links. |
| `README.md`, `CONTRIBUTING.md`, `POLICY.md` | Supported formats, disclosure warning, review checklist, contact/reporting path and licensing policy. Maintainers control changes. |

1. **Submit:** One static version per PR. The template states the entry, version and intended audience, and warns before submission: a public fork or PR can expose the file before it is accepted. Do not use it for confidential previews, private backups or secrets. Users who cannot make that disclosure keep the file local. A draft PR is still not private.
2. **Review:** Keep Actions off in v1. A named maintainer opens the proposed JSON as text and runs the trusted local validator on the candidate bytes, without checking out or executing submission code. Check shape, size, internal checksum, exact-file digest, content, rights and version conflicts; inspect the final diff. Reject changes outside the intake paths. Request a new review after any change to the proposed artifact or index. The validator produces no listing or installation.
3. **List:** A maintainer explicitly accepts the exact artifact, SHA-256, package/version, audience and destination by merging the reviewed PR into the protected branch. Require review for that branch, clear stale approvals after changes, disable force pushes and deletion, and keep direct writes, bypass and approval dismissal tightly limited. Verify the chosen account or organization actually supports the intended protections before inviting submissions. Do not configure auto-merge, contributor write access, cross-repository credentials, privileged PR jobs or auto-publication. If GitHub cannot enforce the intended protection, do not open intake.
4. **Update or withdraw:** Add a new version through the same review; never replace approved bytes under an existing version. A named maintainer can delist a version through a separately reviewed index change and record the decision and public-safe reason. Delisting stops new discovery; it cannot recall copies, scrub public forks or change anything already installed. Set a reporting and urgent withdrawal policy before launch.
5. **Install separately, if approved later:** The user would explicitly download the exact listed artifact, verify bytes against the reviewed digest and review a fresh local destination. Existing local admission checks remain independent. A listing grants no local authority and must never start code, enable a package, install dependencies, or import a credential or grant. The first catalog can work in GitHub alone, without an Agent OS client, GitHub App or background sync.

## Offline preparation and approval boundary

- **Offline example:** From this private checkout run `node test/agent-os/fixtures/marketplace-proposal.js`. The synthetic Welcome Card is decoded with the existing portable codec, reviewed, explicitly listed in a throwaway in-memory index and then withdrawn. The JSON shows the index before review was accepted, after the explicit decision and after withdrawal. It performs no writes, installs, uploads or publication. The fixture suite also refuses changed bytes, invalid formats/digests, duplicate or withdrawn versions and attempts to reuse a catalog ID for a different package. This is not a runtime, a live registry, a maintainer identity policy or a durable audit record.
- **Additional offline preparation:** Draft the repo text and contribution template after the design is agreed. Keep all fixtures unpublished. This proposal and its fixture do not implement or turn on a marketplace.
- **Before going live:** Confirm repository owner/name and public vs invite-only visibility, name the maintainer and independent reviewer, approve submission/license and reporting/withdrawal terms, and separately authorize actual creation and publication. If only one reviewer is available, resolve the review arrangement before enabling public intake; do not quietly bypass a review rule.
- **Separate unresolved gate:** The current Agent OS addendum requires the static portability contract, authenticated creator ownership and approved destination/publication policy before CREATOR-802 implementation or live publication. File-only CREATOR-801 works privately, but the private creator login, workspace and owner-record rules remain unresolved. PR intake needs GitHub accounts, not a new Agent OS login for filing a proposal, but it does not satisfy ownership or override the addendum. If the user wants a public community directory whose initial listings are expressly not verified as creator-owned, that would be an explicit plan change, not an assumed exception.

## Sources checked

- GitHub Docs: [Create a PR from a fork](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-a-pull-request-from-a-fork), [forks and visibility](https://docs.github.com/en/pull-requests/reference/forks), [visibility changes do not recall public forks](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility).
- GitHub Docs: [Protected branches and plan availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [rulesets and review options](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).
- GitHub Docs: [Disable Actions in a repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository), [secure use](https://docs.github.com/en/actions/reference/security/secure-use), [privileged PR workflow guidance](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).
- Agent OS private plan: [Creator portability and marketplace](creator-portability-plan.md) and [local portable artifact v1](portable-package.md), read from the verified private checkout. These are plan and scope sources, not public documentation.
