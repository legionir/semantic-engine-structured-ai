# Agent OS community catalog: private starter

**Ready for local review. Nothing has been created or published on GitHub.**

The suggested first catalog is a separate repository with open submissions from forks, not a branch of Agent OS. It would accept source-free static text cards and widgets only. A named maintainer would manually review and merge a PR. The merge would list the item, never install or run it. This is community curation, not verified creator ownership. Private drafts and account-linked backup are not part of this starter.

| Folder | Use |
| --- | --- |
| `catalog-repo/` | Empty, data-only seed for the eventual separate repository. It contains the index and draft documentation and PR template. This is the only folder intended for a future catalog, after approval and review. |
| `offline-tools/` | Local read-only validator for the maintainer. It checks the exact submitted bytes, the selected index and the effect of a proposed change. Do not add it to the intake repository or run code sent in a PR. |
| `examples/` | An original, synthetic Welcome Card and an example index record. It is not part of the empty catalog. |

## راهنمای کوتاه

پوشهٔ `catalog-repo` قالب مخزن خالیه؛ نمونه داخلش قرار نگرفته. برای امتحان روی دستگاه خودت، فایل نمونه رو با ابزار پوشهٔ `offline-tools` بررسی کن. هیچ مخزنی روی GitHub ساخته نشده و بررسی فایل چیزی رو نصب یا منتشر نمی‌کنه. قبل از باز کردن مخزن باید مالک مخزن، عمومی یا دعوتی بودن، مسئول بررسی و قوانین ارسال مشخص بشن.

## Try it locally

Extract the starter and use Node.js 22 or later. There are no npm dependencies to install.

```sh
node offline-tools/check.mjs index catalog-repo
node offline-tools/check.mjs review sample.welcome-card examples/welcome-card.package.json
```

The second command only prints the verified source text, exact-file SHA-256, package details and a proposed index record. It makes no changes. Compare it with `examples/welcome-card.index-entry.json`. To exercise a listing, work on a disposable local copy of `catalog-repo/`; place the example file at the printed `path`, then append its index record to `entries` and run `index` on that copy. To check an update or withdrawal, add the previous approved local tree as a second directory argument:

```sh
node offline-tools/check.mjs index path/to/candidate-catalog path/to/previous-catalog
```

Checks are structural. They cannot verify who owns a work, whether the body contains private material, whether terms were accepted or who may merge. The local verifier does not open GitHub, execute a package, install anything, sign the index, or approve a release. Use only a trusted local copy of these tools.

## Before asking anyone to submit

1. Decide the exact GitHub owner, repository name and visibility. A public fork or PR can reveal the submission before approval. If you need private submissions, choose invitation-only access and verify the organization's fork policy instead.
2. Name who may review, merge, receive reports and delist an item, including an independent reviewer for catalog changes. Fill the policy placeholders, approve submission/redistribution terms, and choose a separate publication decision. The parent project's license does not establish a license for contributed packages.
3. Only after explicit approval, create the separate repository from a reviewed copy of `catalog-repo/` without importing product history. Protect the default branch, require a reviewed PR and fresh approval after changes, disable force-push, deletion and auto-merge, and avoid direct push or routine bypass. Turn off GitHub Actions; keep secrets, runners, deployment and product credentials out. Verify that the selected owner/plan can enforce the intended protections before opening intake.
4. Start empty. Review any real item individually before listing. Delisting stops future discovery; it cannot recall downloaded files or remove copies from public forks. Download and local installation stay separate choices, with no automatic execution.

These are proposed conditions, not changes that have already been applied. Public listing, account-linked private backup, authenticated product creator ownership and an integrated marketplace are separate and remain unconfigured.

References: [fork PRs](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-a-pull-request-from-a-fork), [protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository), [public fork visibility](https://docs.github.com/en/pull-requests/reference/forks).
