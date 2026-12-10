"use strict";

/*--------------------------------------------------------------------------
| Token contrast gate (UI-7.2, Q7-1)
|--------------------------------------------------------------------------
| WCAG contrast of the text/background pairs the UI actually uses, computed
| from web/public/styles/tokens.css for both themes — no browser needed.
| rgba() fills are composited over their theme background first, so soft
| tints are measured the way the eye sees them.
|
|   node ci/visual/contrast-check.js
|
| Prints every pair with its ratio and exits 1 when an AA pair misses its
| bar (4.5:1 normal text, 3:1 large/bold text and UI component edges,
| WCAG 1.4.11). The rendered screens are gated by contrast-routes.js.
|--------------------------------------------------------------------------*/

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const TOKENS = path.join(REPO, "web", "public", "styles", "tokens.css");

const BAR_NORMAL = 4.5;
const BAR_LARGE = 3.0;
const BAR_UI = 3.0;

/* fg, bg, bar, why. large = bold/large UI text held to 3:1. */
const PAIRS = [
    ["--s-text", "--s-bg", BAR_NORMAL, "body text"],
    ["--s-text", "--s-surface", BAR_NORMAL, "body text on cards"],
    ["--s-text", "--s-surface-2", BAR_NORMAL, "body text on sunken surfaces"],
    ["--s-text-muted", "--s-bg", BAR_NORMAL, "secondary text"],
    ["--s-text-muted", "--s-surface", BAR_NORMAL, "secondary text on cards"],
    ["--s-text-faint", "--s-bg", BAR_NORMAL, "faint text"],
    ["--s-accent-ink", "--s-accent", BAR_LARGE, "accent button label (large/bold)"],
    ["--s-ok-strong", "--s-ok-soft", BAR_NORMAL, "success text on its tint"],
    ["--s-bad-strong", "--s-bad-soft", BAR_NORMAL, "error text on its tint"],
    ["--s-warn", "--s-bg", BAR_NORMAL, "warning text"],
    /* Q7-1 route audit: pairs the rendered screens use */
    ["--s-text-faint", "--s-surface-2", BAR_NORMAL, "faint text on sunken surfaces"],
    ["--s-bad-strong", "--s-surface", BAR_NORMAL, "negative figures on cards"],
    ["--s-bad", "--s-surface", BAR_NORMAL, "error hints on cards"],
    ["--s-bad", "--s-surface-2", BAR_NORMAL, "error hints on sunken surfaces"],
    ["--s-accent-text", "--s-surface-2", BAR_NORMAL, "accent text on sunken surfaces"],
    ["--s-accent-ink", "--s-accent-2-strong", BAR_NORMAL, "label on the accent-2 FAB"],
    ["--s-accent-2-text", "--s-surface", BAR_NORMAL, "accent-2 text on cards (log source)"],
    ["--s-accent-2-text", "--s-surface-2", BAR_NORMAL, "accent-2 text on sunken surfaces"],
    ["--s-text", "--s-code-well", BAR_NORMAL, "text in inset code blocks"],
    ["--s-line-strong", "--s-bg", BAR_UI, "form-control edge (UI)"],
    ["--s-line-strong", "--s-surface", BAR_UI, "form-control edge on cards (UI)"],
    ["--s-line-strong", "--s-surface-2", BAR_UI, "form-control edge on sunken surfaces (UI)"],
    ["--s-line-strong", "--s-surface-3", BAR_UI, "form-control edge on raised fills (UI)"]
];

function parseThemes(source) {

    const themes = { dark: {}, light: {} };
    /* each theme block ends at its first closing brace */
    const block = start => {
        const from = source.indexOf(start);
        return from < 0 ? "" : source.slice(from, source.indexOf("}", from));
    };
    const blocks = [["dark", block(":root {")], ["light", block(':root[data-theme="light"] {')]];

    const decl = /(--s-[a-z0-9-]+)\s*:\s*([^;]+);/g;

    for (const [name, block] of blocks) {
        let match = decl.exec(block);

        while (match) {
            themes[name][match[1]] = match[2].trim();
            match = decl.exec(block);
        }

        decl.lastIndex = 0;
    }

    return themes;
}

function parseColor(value) {

    const hex = /^#([0-9a-f]{6})$/i.exec(value);

    if (hex) {
        const n = parseInt(hex[1], 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }

    const short = /^#([0-9a-f]{3})$/i.exec(value);

    if (short) {
        const [r, g, b] = short[1].split("").map(c => parseInt(c + c, 16));
        return { r, g, b, a: 1 };
    }

    const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);

    if (rgba) {
        return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
    }

    return null;
}

function composite(fg, bg) {

    const a = fg.a + bg.a * (1 - fg.a);

    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };

    return {
        r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
        g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
        b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
        a
    };
}

function luminance({ r, g, b }) {

    const linear = channel => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };

    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratio(fg, bg) {

    const l1 = luminance(fg);
    const l2 = luminance(bg);

    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function check(themes) {

    const rows = [];

    for (const theme of ["dark", "light"]) {
        const vars = themes[theme];
        const page = parseColor(vars["--s-bg"]);

        for (const [fgName, bgName, bar, label] of PAIRS) {
            const fgRaw = parseColor(vars[fgName]);
            const bgRaw = bgName === "--s-bg" ? page : parseColor(vars[bgName]);

            if (!fgRaw || !bgRaw || !page) {
                rows.push({ theme, fg: fgName, bg: bgName, label, status: "unresolved", ratio: null, bar });
                continue;
            }

            const flat = bgRaw.a < 1 ? composite(bgRaw, page) : bgRaw;
            const text = composite(fgRaw, flat);
            const value = ratio(text, { ...flat, a: 1 });

            rows.push({ theme, fg: fgName, bg: bgName, label, status: value >= bar ? "pass" : "fail", ratio: Math.round(value * 100) / 100, bar });
        }
    }

    return rows;
}

function main() {

    const themes = parseThemes(fs.readFileSync(TOKENS, "utf8"));
    const rows = check(themes);
    const failed = rows.filter(row => row.status !== "pass");

    for (const row of rows) {
        const mark = row.status === "pass" ? "ok  " : "FAIL";
        const value = row.ratio === null ? row.status : `${row.ratio}:1 vs ${row.bar}:1`;
        process.stdout.write(`${mark} [${row.theme}] ${row.fg} on ${row.bg} (${row.label}): ${value}\n`);
    }

    process.stdout.write(`${rows.length - failed.length}/${rows.length} pairs pass\n`);

    if (failed.length > 0) {
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main();
}

module.exports = { parseThemes, parseColor, composite, luminance, ratio, check, PAIRS, BAR_UI };
