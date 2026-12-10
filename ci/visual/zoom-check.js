"use strict";

/*--------------------------------------------------------------------------
| 200% text-size gate (Q7-4) — every screen at 360 px, real Chrome
|--------------------------------------------------------------------------
| Android's font-size setting (and WCAG 1.4.4) scales every font, px
| included, while the viewport stays 360 px wide. The UI sizes text in
| px, so the browser's default-font setting would change nothing; this
| check doubles each element's computed font-size (and a px line-height)
| in place, the way the system font scale does, then asserts on every
| screen of ci/visual/harness.js:
|
|   overflow  the page scrolls sideways, or an element pokes past the
|             right edge outside a horizontal scroller
|   clipped   a label's text is cut by its own box or by an ancestor
|             with overflow hidden/clip (scrollers excepted); a long
|             value truncated with an ellipsis and a title is allowed
|
|   node ci/visual/zoom-check.js [outDir] [--only <regex>] [--scale 2]
|
| Writes zoom-check.json to outDir (default docs/audit-evidence/ui) and
| exits 1 on any finding.
|--------------------------------------------------------------------------*/

const fs = require("fs");
const path = require("path");
const harness = require("./harness");

const TOKEN = "testtoken-zoom1";

function args(argv) {
    const out = { outDir: path.join(harness.REPO, "docs", "audit-evidence", "ui"), only: null, scale: 2, theme: "light" };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--only") out.only = new RegExp(argv[++i]);
        else if (argv[i] === "--scale") out.scale = Number(argv[++i]);
        else if (argv[i] === "--theme") out.theme = argv[++i];
        else out.outDir = path.resolve(argv[i]);
    }
    return out;
}

/* In-page: scale every font the way the system font-size setting does. */
function scaleText(factor) {
    const skip = el => el.closest(".xterm, .terminal-host");
    const plan = [];
    for (const el of document.querySelectorAll("body, body *")) {
        if (skip(el)) continue;
        const s = getComputedStyle(el);
        const size = parseFloat(s.fontSize);
        const line = s.lineHeight.endsWith("px") ? parseFloat(s.lineHeight) : null;
        plan.push([el, size, line]);
    }
    for (const [el, size, line] of plan) {
        el.style.setProperty("font-size", size * factor + "px", "important");
        if (line) el.style.setProperty("line-height", line * factor + "px", "important");
    }
    return plan.length;
}

/* In-page: horizontal overflow and clipped labels. */
function layoutFindings() {

    const W = document.documentElement.clientWidth;
    const shown = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    /* an open dialog or sheet is what is on screen (same rule as TOP_LAYER) */
    const open = [...document.querySelectorAll("dialog[open], [role=dialog], [aria-modal=true], .sheet.open, .sheet[open], .modal.open")].filter(shown);
    const scope = open.length ? open[open.length - 1] : document.body;
    const name = el => (el.id ? "#" + el.id : el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""));
    const text = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
    const hidden = el => {
        const s = getComputedStyle(el); const r = el.getBoundingClientRect();
        return !r.width || !r.height || s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0
            || el.closest("[inert], [aria-hidden=true], .visually-hidden, .sr-only, .xterm, .terminal-host, [hidden]")
            || (s.position === "absolute" && r.width <= 1 && r.height <= 1);
    };
    const scroller = (el, axis) => {
        const s = getComputedStyle(el); const o = axis === "x" ? s.overflowX : s.overflowY;
        return o === "auto" || o === "scroll";
    };
    const inScrollerX = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scroller(p, "x") && p.scrollWidth > p.clientWidth + 1) return true; return false; };

    const findings = { hOverflow: document.documentElement.scrollWidth > W + 1, pageWidth: document.documentElement.scrollWidth, offRight: [], clipped: [] };

    for (const el of scope.querySelectorAll("*")) {
        if (hidden(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight * 3) continue;
        const own = text(el);

        if (r.right > W + 1 && r.left < W && !inScrollerX(el) && findings.offRight.length < 12) {
            findings.offRight.push({ target: name(el), right: Math.round(r.right), text: own.slice(0, 40) });
        }
        if (!own) continue;

        const s = getComputedStyle(el);
        const titled = !!(el.getAttribute("title") || el.getAttribute("aria-label") || el.closest("[title]"));
        const ellipsis = s.textOverflow === "ellipsis";
        const clips = v => v === "hidden" || v === "clip";
        let cut = null;

        if ((clips(s.overflowX) && el.scrollWidth > el.clientWidth + 1) || (clips(s.overflowY) && el.scrollHeight > el.clientHeight + 1)) cut = "own box";
        for (let p = el.parentElement; !cut && p && p !== document.body; p = p.parentElement) {
            const ps = getComputedStyle(p);
            if (scroller(p, "x") || scroller(p, "y")) break;
            if (!clips(ps.overflowX) && !clips(ps.overflowY)) continue;
            const pr = p.getBoundingClientRect();
            if ((clips(ps.overflowX) && (r.right > pr.right + 1 || r.left < pr.left - 1)) || (clips(ps.overflowY) && (r.bottom > pr.bottom + 1 || r.top < pr.top - 1))) cut = "by " + name(p);
        }
        if (cut && !(ellipsis && titled) && findings.clipped.length < 20) {
            findings.clipped.push({ target: name(el), text: own.slice(0, 50), cut, ellipsis });
        }
    }
    return findings;
}

async function main() {

    const opts = args(process.argv.slice(2));
    const puppeteer = harness.loadModule(["puppeteer-core", "puppeteer"]);
    const exe = harness.findBrowser();
    if (!puppeteer || !exe) { console.error("browser or puppeteer-core unavailable"); process.exit(2); }

    const app = await harness.bootApp(TOKEN);
    const browser = await harness.launch(puppeteer, exe);
    const results = [];
    try {
        for (const screen of harness.screens(TOKEN)) {
            if (opts.only && !opts.only.test(screen.name)) continue;
            if (screen.width && screen.width !== 360) continue;
            const { page, opened } = await harness.openScreen(browser, app.base, screen, { theme: opts.theme, width: 360, height: 800 });
            try {
                const scaled = await page.evaluate(scaleText, opts.scale);
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                const f = await page.evaluate(layoutFindings);
                const count = (f.hOverflow ? 1 : 0) + f.offRight.length + f.clipped.length + (opened ? 0 : 1);
                results.push({ screen: screen.name, opened, scaled, ...f, count });
                console.log(`${count ? "FAIL" : "ok  "} ${screen.name}: ${f.hOverflow ? `page ${f.pageWidth}px wide, ` : ""}${f.offRight.length} past the edge, ${f.clipped.length} clipped${opened ? "" : ", did not open"}`);
                for (const o of f.offRight.slice(0, 4)) console.log(`       edge    ${o.target} right=${o.right} "${o.text}"`);
                for (const c of f.clipped.slice(0, 6)) console.log(`       clipped ${c.target} ${c.cut} "${c.text}"`);
            } finally {
                await page.close();
            }
        }
    } finally {
        await browser.close();
        await app.close();
    }

    const failures = results.reduce((n, r) => n + r.count, 0);
    fs.mkdirSync(opts.outDir, { recursive: true });
    fs.writeFileSync(path.join(opts.outDir, "zoom-check.json"), JSON.stringify({ generated: new Date().toISOString(), width: 360, scale: opts.scale, failures, results }, null, 1));
    console.log(`${results.length} screens at ${opts.scale * 100}% text, ${failures} findings`);
    if (failures > 0) process.exitCode = 1;
}

if (require.main === module) {
    main().catch(err => { console.error(err); process.exit(1); });
}

module.exports = { scaleText, layoutFindings };
