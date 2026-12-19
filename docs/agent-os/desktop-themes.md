# Desktop themes, local pilot

The Desktop ships with its built-in look. `themes/agent-os-glass/` is the first optional package. Its palette, soft elevation, rounded surfaces, atmospheric portal and crystal are based on the supplied design system and concept image. The image in the concept ZIP had interface controls baked in, so the wallpaper and crystal were drawn separately. Panel text is rendered on opaque, contrast-bounded backplates. The spatial dock, navigation and other layout changes are not part of the theme.

## Make, preview and admit a theme

Use `node bin/agent-os-theme.js` from this checkout, with Node 20 or newer and the repository dependencies installed:

```sh
node bin/agent-os-theme.js build themes/agent-os-glass
node bin/agent-os-theme.js check themes/agent-os-glass
node bin/agent-os-theme.js preview themes/agent-os-glass
node bin/agent-os-theme.js pack themes/agent-os-glass ./glass-review
```

Fork the example under your own namespaced ID. Make changes in `manifest.json`, `tokens.json`, and local assets. `build` replaces the generated CSS. `check` is read-only and compares the supplied stylesheet byte for byte with a fresh compile. It prints the digest of the exact bundle, including the license notices and generated CSS. `preview` runs on an ephemeral loopback port with no app APIs or remote sources, synthetic data, and light/dark comparisons. Use the browser viewport, zoom, keyboard and accessibility settings to check phone, 200% zoom, focus, forced colors and reduced motion. Close the preview process when done. `pack` copies the exact bytes into a new review folder. Portability is a folder of local files; no archive upload, remote publishing or package execution is supported.

Review the staged files, the source and rights for each asset, and the preview. On the **same installation data home used by the server**, admit the exact reviewed digest and record a local review identifier:

```sh
node bin/agent-os-theme.js admit ./glass-review REVIEWED_BUNDLE_DIGEST LOCAL_REVIEW_ID
node bin/agent-os-theme.js delist REVIEWED_BUNDLE_DIGEST
node bin/agent-os-theme.js withdraw REVIEWED_BUNDLE_DIGEST
```

These are distinct operations, not a sequence required to activate. Delisting hides a revision from new selections while preserving existing selections and eligible rollbacks. Withdrawal blocks serving or rolling back to that exact revision. Re-run the review for new versions. Admission does not select anything and there is no automatic migration of selections or overrides.

## Use on an installation

Set `AGENT_OS_ENABLE_DESKTOP_THEMES=1` only on a single-owner installation with password-required Console mode. The server and local CLI must use the same `STRUCTURED_AI_DATA_HOME` (or default installation data directory). Keep it on a supported local filesystem. If a process was killed while writing and left `agent-os-appearance/run.lock`, stop every process using that data home before removing that one lock. The last committed state remains readable. Appearance state lives in a separate private `agent-os-appearance` directory. It is not part of layout or project backups. For WOFF2 packages, install the system `ots-sanitize` utility on the operator's host; packages containing fonts fail validation without it. Agent OS Glass inherits the shell's already-local Plus Jakarta Sans and needs no additional font tooling.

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
| `surface.treatment` | `solid` or `glass`, a shell-owned tint over a bounded opaque surface |
| `density.decorative`, `motion.decorative` | Decorative gap 0–6 px (personalizable) and/or transition duration 0–200 ms (reduced motion wins) |

V1 uses stable `major.minor.patch` versions and contract `{ "min": 1, "max": 1 }`. Assets need explicit media type, byte size, SHA-256 and matching notices under `LICENSES/`. The package allows at most 64 regular files, 32 assets and 16 MiB total. Images are metadata-free, non-interlaced, static 8-bit RGB/RGBA PNGs, at most 4 MiB and 8 million pixels. WOFF2 files require a matching signature, bounded tables and sanitizer approval. A theme cannot add SVG, HTML, scripts, free-form CSS, links, remote dependencies, layout profiles, accessibility settings, or capabilities. The browser mounts only verified same-origin styles and the server rechecks the exact scope before serving assets.
