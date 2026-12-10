"use strict";

/*--------------------------------------------------------------------------
| Route contrast gate (Q7-1) — every screen, both themes, real Chrome
|--------------------------------------------------------------------------
| ci/visual/contrast-check.js proves the token pairs; this one proves the
| rendered screens: Home tabs, console tabs, every console dialog/sheet and
| the sign-in page (ci/visual/harness.js), light + dark, at 360x800.
|
|   text  axe-core color-contrast: 4.5:1, 3:1 for large/bold text (AA)
|   ui    form-control boundaries (input, select, textarea, checkbox,
|         radio, switch): border or fill vs. what is behind it, 3:1
|         (WCAG 1.4.11)
|
|   node ci/visual/contrast-routes.js [outDir] [--only <regex>] [--theme light|dark]
|
| Writes contrast-routes.json + contrast-routes.html to outDir (default
| docs/audit-evidence/ui) and exits 1 on any failure.
|--------------------------------------------------------------------------*/

const fs = require("fs");
const path = require("path");
const harness = require("./harness");

const TOKEN = "testtoken-contrast1";
const BAR_UI = 3;

function args(argv) {
    const out = { outDir: path.join(harness.REPO, "docs", "audit-evidence", "ui"), only: null, themes: ["light", "dark"] };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--only") out.only = new RegExp(argv[++i]);
        else if (argv[i] === "--theme") out.themes = [argv[++i]];
        else out.outDir = path.resolve(argv[i]);
    }
    return out;
}

/* In-page: non-text contrast of form-control boundaries. */
function uiBoundaries(bar) {

    const parse = value => {
        const m = /rgba?\(([^)]+)\)/.exec(value || "");
        if (!m) return null;
        const [r, g, b, a] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return { r, g, b, a: Number.isFinite(a) ? a : 1 };
    };
    const over = (fg, bg) => {
        const a = fg.a + bg.a * (1 - fg.a);
        if (!a) return { r: 0, g: 0, b: 0, a: 0 };
        const mix = k => (fg[k] * fg.a + bg[k] * bg.a * (1 - fg.a)) / a;
        return { r: mix("r"), g: mix("g"), b: mix("b"), a };
    };
    const lum = ({ r, g, b }) => {
        const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    const backdrop = el => {
        const stack = [];
        for (let p = el; p; p = p.parentElement) {
            const c = parse(getComputedStyle(p).backgroundColor);
            if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
        }
        let base = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
        return base;
    };
    const hex = c => "#" + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
    const visible = el => {
        const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.1 && r.bottom > 0 && r.top < innerHeight && !el.closest("[inert], [aria-hidden=true]");
    };
    const name = el => (el.id ? "#" + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""));

    /* covered by a dialog/sheet drawn on top: not what the user sees */
    const covered = el => {
        const r = el.getBoundingClientRect();
        const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 12), 0), innerHeight - 1);
        const hit = document.elementFromPoint(x, y);
        return !hit || !(hit === el || el.contains(hit) || hit.contains(el));
    };
    /* a borderless control inside a bordered field (the composer): the
       field's edge is the boundary the user sees */
    const boundaryOf = (el, s) => {
        let node = el;
        for (let depth = 0; depth < 4 && node; depth++, node = node.parentElement) {
            const cs = depth === 0 ? s : getComputedStyle(node);
            const hasBorder = ["Top", "Bottom"].some(k => parseFloat(cs["border" + k + "Width"]) >= 1 && cs["border" + k + "Style"] !== "none" && (parse(cs["border" + k + "Color"]) || { a: 0 }).a > 0);
            const fill = parse(cs.backgroundColor);
            if (hasBorder || (fill && fill.a > 0 && depth > 0)) return { node, cs };
        }
        return { node: el, cs: s };
    };

    const failures = [];
    const controls = document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=range]):not([type=color]), select, textarea, [role=switch], [role=checkbox]:not(input)');
    for (const el of controls) {
        if (!visible(el) || el.disabled || covered(el)) continue;
        const { node: box, cs: s } = boundaryOf(el, getComputedStyle(el));
        const behind = backdrop(box.parentElement || box);
        const fill = parse(s.backgroundColor);
        const flatFill = fill && fill.a > 0 ? over(fill, behind) : behind;
        const sides = ["Top", "Right", "Bottom", "Left"].filter(k => parseFloat(s["border" + k + "Width"]) >= 1 && s["border" + k + "Style"] !== "none");
        const border = sides.length ? parse(s["border" + sides[sides.length > 2 ? 2 : 0] + "Color"]) : null;
        const borderRatio = border && border.a > 0 ? ratio(over(border, flatFill), behind) : 1;
        const fillRatio = ratio(flatFill, behind);
        /* native checkbox/radio draw their own box: accent-color or UA */
        if ((el.type === "checkbox" || el.type === "radio") && getComputedStyle(el).appearance !== "none") continue;
        const best = Math.max(borderRatio, fillRatio);
        if (best < bar) {
            failures.push({ target: name(el) + (box === el ? "" : " (in " + name(box) + ")"), html: el.outerHTML.slice(0, 160), border: border ? hex(over(border, flatFill)) : null, fill: hex(flatFill), behind: hex(behind), ratio: Math.round(best * 100) / 100, bar });
        }
    }
    return failures;
}

async function checkScreen(browser, base, screen, theme, axeSource) {

    const { page, opened, errors } = await harness.openScreen(browser, base, screen, { theme });
    try {
        await page.evaluate(axeSource);
        const result = await page.evaluate(async () => {
            const res = await window.axe.run(document, { runOnly: { type: "rule", values: ["color-contrast"] }, resultTypes: ["violations"] });
            return res.violations.flatMap(v => v.nodes.map(n => {
                const d = (n.any[0] && n.any[0].data) || {};
                return { target: n.target.join(" "), html: n.html.slice(0, 160), fg: d.fgColor, bg: d.bgColor, ratio: d.contrastRatio, bar: Number(String(d.expectedContrastRatio || "4.5").replace(":1", "")), fontSize: d.fontSize, fontWeight: d.fontWeight };
            }));
        });
        const ui = await page.evaluate(uiBoundaries, BAR_UI);
        const appliedTheme = await page.evaluate(() => document.documentElement.getAttribute("data-theme") || "dark");
        return { screen: screen.name, theme, appliedTheme, opened, errors, text: result, ui };
    } finally {
        await page.close();
    }
}

function escape(text) {
    return String(text == null ? "" : text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function html(report) {
    const rows = report.results.flatMap(r => [
        ...r.text.map(f => ["text", r, f, f.fg, f.bg]),
        ...r.ui.map(f => ["ui", r, f, f.border || f.fill, f.behind])
    ]).map(([kind, r, f, fg, bg]) => `<tr><td>${escape(r.theme)}</td><td>${escape(r.screen)}</td><td>${kind}</td><td><code>${escape(f.target)}</code></td>`
        + `<td><span class="sw" style="background:${escape(fg)}"></span>${escape(fg)}</td><td><span class="sw" style="background:${escape(bg)}"></span>${escape(bg)}</td>`
        + `<td>${escape(f.ratio)}:1 / ${escape(f.bar)}:1</td><td><code>${escape(f.html)}</code></td></tr>`);
    const screens = report.results.map(r => `<li>${escape(r.theme)} · ${escape(r.screen)}: ${r.opened ? "" : "<b>did not open</b> · "}${r.text.length} text, ${r.ui.length} UI</li>`);
    return `<!doctype html><meta charset="utf-8"><title>Route contrast (Q7-1)</title>
<style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 6px;vertical-align:top}code{font-size:12px}.sw{display:inline-block;width:12px;height:12px;border:1px solid #888;margin-right:4px}</style>
<h1>Route contrast — ${report.failures === 0 ? "pass" : report.failures + " failures"}</h1>
<p>${escape(report.generated)} · ${report.results.length} screen×theme checks · text AA 4.5:1 (3:1 large) · UI 3:1</p>
${rows.length ? `<table><tr><th>theme</th><th>screen</th><th>kind</th><th>target</th><th>fg</th><th>bg</th><th>ratio</th><th>html</th></tr>${rows.join("\n")}</table>` : "<p>No failures.</p>"}
<h2>Screens</h2><ul>${screens.join("")}</ul>`;
}

async function main() {

    const opts = args(process.argv.slice(2));
    const puppeteer = harness.loadModule(["puppeteer-core", "puppeteer"]);
    const axe = harness.loadModule(["axe-core"]);
    const exe = harness.findBrowser();
    if (!puppeteer || !exe || !axe) { console.error("browser, puppeteer-core or axe-core unavailable"); process.exit(2); }

    const app = await harness.bootApp(TOKEN);
    const browser = await harness.launch(puppeteer, exe);
    const results = [];
    try {
        for (const theme of opts.themes) {
            for (const screen of harness.screens(TOKEN)) {
                if (opts.only && !opts.only.test(screen.name)) continue;
                const r = await checkScreen(browser, app.base, screen, theme, axe.source);
                results.push(r);
                const mark = r.text.length + r.ui.length === 0 && r.opened && r.appliedTheme === theme ? "ok  " : "FAIL";
                console.log(`${mark} [${theme}] ${screen.name}: ${r.text.length} text, ${r.ui.length} ui${r.opened ? "" : ", did not open"}${r.appliedTheme === theme ? "" : ", theme not applied"}`);
                for (const f of [...r.text, ...r.ui].slice(0, 6)) console.log(`       ${f.target} ${f.ratio}:1 < ${f.bar}:1 ${f.fg || f.border || f.fill || ""} on ${f.bg || f.behind || ""}`);
            }
        }
    } finally {
        await browser.close();
        await app.close();
    }

    const failures = results.reduce((n, r) => n + r.text.length + r.ui.length + (r.opened ? 0 : 1) + (r.appliedTheme === r.theme ? 0 : 1), 0);
    const report = { generated: new Date().toISOString(), bars: { text: 4.5, large: 3, ui: BAR_UI }, failures, results };
    fs.mkdirSync(opts.outDir, { recursive: true });
    fs.writeFileSync(path.join(opts.outDir, "contrast-routes.json"), JSON.stringify(report, null, 1));
    fs.writeFileSync(path.join(opts.outDir, "contrast-routes.html"), html(report));
    console.log(`${results.length} screen checks, ${failures} failures; report in ${opts.outDir}`);
    if (failures > 0) process.exitCode = 1;
}

if (require.main === module) {
    main().catch(err => { console.error(err); process.exit(1); });
}

module.exports = { uiBoundaries, html };
