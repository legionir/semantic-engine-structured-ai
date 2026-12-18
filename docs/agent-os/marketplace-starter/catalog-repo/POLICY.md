# Catalog policy: review draft

**Do not open intake until these fields are resolved and approved.**

| Decision | Status |
| --- | --- |
| Repository owner, name and public or invite-only visibility | Not selected |
| Named maintainers and independent review arrangement | Not selected |
| Submission and redistribution terms, and accepted package licenses | Not approved |
| Private reporting contact and withdrawal process | Not approved |

## Review before listing

- Check the exact proposed package ID, version, type, filename, file SHA-256 and base snapshot. Inspect the text and confirm its disclosure and redistribution are authorized; GitHub account attribution is not proof of rights or Agent OS identity. Keep workflows off. Do not execute a submission or accept changes beyond a single entry and its index record.
- Require a fresh review if the artifact or index changes. Only the maintainers' explicit merge of the reviewed version lists it. Never replace a listed or withdrawn version with different bytes, reassign a catalog ID, or turn approval into automatic installation.
- To delist, a maintainer removes the current file and listing, preserves a version tombstone with the exact former SHA-256, and records a public-safe reason in review history. Do not put sensitive details into the public record. Withdrawal stops discovery but does not recall files, change existing installs or erase public forks. Use the approved private contact for reports once established.
