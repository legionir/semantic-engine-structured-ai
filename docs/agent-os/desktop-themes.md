# Desktop themes, local pilot

The Desktop ships with its built-in look. `themes/agent-os-glass/` is the first optional package. Its palette, soft elevation, rounded surfaces, atmospheric portal and crystal are based on the supplied design system and concept image. The image in the concept ZIP had interface controls baked in, so the wallpaper and crystal were drawn separately. Project panes retain opaque, contrast-bounded backplates. The glass treatment lets the Desktop wallpaper extend behind the header, launcher, workspace and taskbar. Those containers are transparent, while their controls use local tinted glass with 24px backdrop blur. Small plates back exposed labels and status text; the pane content stays on the same contrast-bounded palette. Active launcher and taskbar pills track the current window. Window buttons keep their actions, order and targets and draw rounded line icons. Theme packages cannot add or move a control. The spatial dock and redesigned navigation remain outside the theme. Browsers without CSS style queries use the existing workspace wallpaper and standard chrome.

## Make a theme

Use `node bin/agent-os-theme.js` from this checkout or a local Agent OS installation, with Node 20 or newer and the repository dependencies installed. Fork `themes/agent-os-glass/` under a new directory and a namespaced ID you control. Change the `name`, `version`, `author` and `license` in `manifest.json`. Keep both `light` and `dark` objects in `tokens.json`; use `{}` for either mode to inherit all its defaults. If you remove an asset, remove its manifest entry and every token that refers to its ID. If you replace one, update its byte count and SHA-256 and document its source and rights in `LICENSES/`.

```sh
node bin/agent-os-theme.js build ./my-theme
node bin/agent-os-theme.js check ./my-theme
node bin/agent-os-theme.js preview ./my-theme
node bin/agent-os-theme.js pack-file ./my-theme ./my-theme.aostheme
```

`build` replaces generated CSS; don't hand edit it. `check` recompiles and compares the result byte for byte. `preview` serves a synthetic comparison on a loopback port and does not sign in, activate anything or load outside resources. Check both modes, keyboard focus, 200% zoom at phone width, forced colors and reduced motion. Stop the process when done. `pack-file` only creates a new file and never replaces an existing one. Repacking unchanged source bytes produces the same file. Give the recipient that one file; there are no dependencies to fetch or installer to run. The older `pack SOURCE NEW_DIRECTORY` still makes a review folder.

## Review and admit a third-party theme file

Run these commands yourself as the installation owner/operator, using a trusted Agent OS copy. Keep the downloaded file separate from the private Agent OS data home. The file contains no review authority. The author and license fields are maker claims, not verified identity or rights.

```sh
node bin/agent-os-theme.js inspect-file ./my-theme.aostheme --notices
node bin/agent-os-theme.js preview-file ./my-theme.aostheme
```

Both commands validate the entire file before showing results. Inspect prints the manifest attribution, assets, license notices and two different digests:

- **`fileDigest`** is the SHA-256 of the actual `.aostheme` file. Preview prints the digest of the bytes it loaded. Use this value to record review and admit the file.
- **`bundleDigest`** identifies the checked package contents. The private catalog and the existing activation, delist, withdrawal and rollback controls use this value, not `fileDigest`.

Read the notices, check the origin and rights of the artwork and fonts, and look at both modes in the preview. If the file does not pass inspection, or if the preview showed a different digest, stop and get a corrected file. Do not rebuild a file someone sent you to make it pass: that would be a different file. WOFF2 files fail validation if the host lacks OpenType Sanitizer (`ots-sanitize`).

After you have reviewed the exact file, record a new review JSON in a directory only the operator controls. Replace `REVIEWED_FILE_DIGEST` with the digest copied from the preview you actually reviewed. Choose a short local ID such as `my-theme-1-review`:

```sh
node bin/agent-os-theme.js review-file ./my-theme.aostheme REVIEWED_FILE_DIGEST my-theme-1-review ./my-theme-review.json
```

This only records your review; it does not update the catalog. Do not accept a review record from the maker. It is a local record, not a signed approval or a substitute for your review. If you choose to admit the theme, run the next command with the **same data home as the server** and the expected digest from your trusted review:

```sh
node bin/agent-os-theme.js admit-file ./my-theme.aostheme REVIEWED_FILE_DIGEST ./my-theme-review.json
```

Admission repeats validation, requires the package and local record to agree, and saves the review next to the exact eligible revision in the private catalog. The raw container is not installed as web content. Admission never activates it. Open **Appearance** or **Project appearance** in a password-owner session to preview and opt in. Admission operates under the local installation's filesystem permissions; there is no HTTP upload, remote creator account or publishing service. On a duplicate digest, the existing entry and review are left as they were.

For a trusted tree already reviewed as local source, the previous folder admission command still works, keyed by `bundleDigest`. These catalog commands affect the exact revision, not every version of a theme:

```sh
node bin/agent-os-theme.js admit ./my-theme-folder REVIEWED_BUNDLE_DIGEST LOCAL_REVIEW_ID
node bin/agent-os-theme.js delist REVIEWED_BUNDLE_DIGEST
node bin/agent-os-theme.js withdraw REVIEWED_BUNDLE_DIGEST
```

Delisting hides a revision from new selections while preserving existing selections and eligible rollbacks. Withdrawal also blocks serving or rolling back to that exact revision. New versions require a new review and opt-in; old selections and overrides do not migrate automatically.

### Local file format, revision 1

Use `pack-file` rather than making a container by hand. For compatibility, the byte format is the ASCII header `AOSTHEME1` followed by LF, a two-byte file count, then each entry in ascending ASCII path order. Each entry is a two-byte path length, a four-byte content length, the ASCII path, and its exact bytes. Integers are unsigned and big-endian. The path limit is 80 bytes, the entry limit is 64, and the total content limit is 16 MiB. Only the documented theme paths are accepted. No compression, symlink or permission metadata, duplicate paths (even differing only by case), extra bytes, or extraction step. This is packaging only: the normal manifest, tokens, license, asset and canonical CSS checks still apply.

## Use on an installation

Set `AGENT_OS_ENABLE_DESKTOP_THEMES=1` only on a single-owner installation with password-required Console mode. The server and local CLI must use the same `STRUCTURED_AI_DATA_HOME` (or default installation data directory). Keep it on a supported local filesystem. If a process was killed while writing and left `agent-os-appearance/run.lock`, stop every process using that data home before removing that one lock. The last committed state remains readable. Appearance state lives in a separate private `agent-os-appearance` directory. It is not part of layout or project backups. For WOFF2 packages, install the system `ots-sanitize` utility on the operator's host; packages containing fonts fail validation without it. Agent OS Glass inherits the shell's local Plus Jakarta Sans for headings and local Inter for the launcher rows and header controls. The Glass package itself contains no fonts and needs no additional font tooling. The `1.1.0` revision uses the concept's `#FBF8FF` light surface, electric-blue decoration, and 22px panels. Its dark project surfaces remain within the existing contrast envelope; the exact concept navy colors are used in the trusted launcher backing, not admitted as unrestricted package surface colors.

The password-authenticated Desktop shows **Appearance**. **Project appearance** is in an exact project pane. Review a named revision in the synthetic preview and choose **Use …** to apply it. The project pane inherits the Desktop unless you choose its own theme or explicitly use the built-in look there. The current system/light/dark setting is independent. Personalization has separate light and dark values and is pinned to that base revision. Preview and confirm updates separately. Use **Preview previous revision** for rollback. The **Use built-in appearance** button in the Desktop header clears active themes across Desktop and project panes without closing windows. If the server cannot save the reset, the tab still switches to the built-in look and tells you the reset was not persisted. Withdrawal or a lost project authorization is enforced immediately for new requests; existing tabs recheck on focus and at least once a minute while visible.

## Revision 1 token reference

Both `light` and `dark` objects must be present. Each can omit any role to use the shell fallback. `surface.panel` and `surface.canvas` use opaque `#RRGGBB` with each channel in `0–34` (dark) or `243–255` (light). The shell keeps control, text, focus, warning and permission colors.

| Role | Accepted data / scope |
|---|---|
| `surface.panel`, `surface.canvas` | Bounded hex surface colors |
| `accent.decoration` | Hex color, decorative accents only; personalizable |
| `heading.font`, `heading.size` | Declared WOFF2 asset ID and/or 24–38 px for the decorative workspace heading |
| `desktop.icon` | Declared PNG ≤256 px per side, decorative workspace marker only |
| `desktop.wallpaper` | Declared PNG ID, painted behind shell-owned legibility backplates; personalizable |
| `surface.radius`, `surface.elevation` | Radius 8–24 px and/or `flat`, `soft`, `deep` |
| `surface.treatment` | `solid` or `glass`; the shell uses a bounded tint on text backplates and controlled translucency on shell controls |
| `density.decorative`, `motion.decorative` | Decorative gap 0–6 px (personalizable) and/or transition duration 0–200 ms (reduced motion wins) |

V1 uses stable `major.minor.patch` versions and contract `{ "min": 1, "max": 1 }`. Assets need explicit media type, byte size, SHA-256 and matching notices under `LICENSES/`. The package allows at most 64 regular files, 32 assets and 16 MiB total. Images are metadata-free, non-interlaced, static 8-bit RGB/RGBA PNGs, at most 4 MiB and 8 million pixels. WOFF2 files require a matching signature, bounded tables and sanitizer approval. A theme cannot add SVG, HTML, scripts, free-form CSS, links, remote dependencies, layout profiles, accessibility settings, or capabilities. The browser mounts only verified same-origin styles and the server rechecks the exact scope before serving assets.
