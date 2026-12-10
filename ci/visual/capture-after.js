"use strict";
/* B+C/F0-5 baseline capture (puppeteer; playwright is not installed on this host). */
/* Boots the app on an ephemeral port with a fixed token, screenshots home + */
/* console routes at 360x800 / 390x844 / 412x915 in light + dark, runs the DOM */
/* audit (overflow, small targets, tiny text, clipped labels, console errors) */
/* and writes PNGs + _audit.json + report to docs/audit-evidence/screenshots/after. */
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const REPO = path.resolve(__dirname, "..", "..");
const { removeTempDirs } = require(path.join(REPO, "test", "helpers", "cleanup"));
const { useTestModels } = require(path.join(REPO, "test", "helpers", "test-models"));
const OUT = process.argv[2] || path.join(REPO, "docs", "audit-evidence", "screenshots", "after");
const TOKEN = "testtoken-after1";
/* Q7-6: phones + tablet/desktop widths in one baseline run. */
const WIDTHS = [360, 390, 412, 768, 1440];
const HEIGHTS = { 360: 800, 390: 844, 412: 915, 768: 1024, 1440: 900 };
const THEMES = ["light", "dark"];
function findBrowser() {
  return [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].filter(Boolean).find(f => f && fs.existsSync(f)) || null; // existsSync returns false (never throws) for missing paths
}
/* optional peer: neither package is a dependency, so missing module is a normal skip, not an error. */
function loadPuppeteer() { for (const n of ["puppeteer-core", "puppeteer"]) { try { return require(n); } catch { /* not installed: fall through to null */ } } return null; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGES = [
  ["home-dashboard", "/?token=" + TOKEN],
  ["home-chat", "/?tab=chat&token=" + TOKEN],
  ["home-projects", "/?tab=projects&token=" + TOKEN],
  ["console-chat", "/console?token=" + TOKEN],
];
const CLICKS = [["console-terminal", "#tabTerminal"], ["console-files", "#tabFiles"], ["console-more", "#tabMore"]];
async function main() {
  const puppeteer = loadPuppeteer(); const exe = findBrowser();
  if (!puppeteer || !exe) { console.error("browser unavailable"); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const WS = fs.mkdtempSync(path.join(os.tmpdir(), "visual-ws-")); const DH = fs.mkdtempSync(path.join(os.tmpdir(), "visual-data-"));
  Object.assign(process.env, { WORKSPACE_ROOT: WS, STRUCTURED_AI_DATA_HOME: DH, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false" });
  useTestModels();
  const model = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "A short answer." } }] })); }); });
  await new Promise(r => model.listen(0, "127.0.0.1", r));
  process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;
  const runtime = require(path.join(REPO, "agent", "agent.js"));
  const { createServer } = require(path.join(REPO, "web", "server.js"));
  const web = createServer(runtime, { token: TOKEN, apiRateLimit: 100000 });
  const addr = await web.listen(0, "127.0.0.1"); const B = `http://127.0.0.1:${addr.port}`;
  /* Cross-platform deterministic rendering: the bundled UI/mono faces are the
     same files everywhere, but ClearType (Windows) and FreeType (Linux) rasterize
     edges differently. Grayscale + no hinting renders the same pixels on both,
     so a 0.1% baseline gate can hold across machines. */
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-lcd-text", "--font-render-hinting=none"] });
  const report = [];
  try {
    for (const theme of THEMES) { for (const w of WIDTHS) {
      const h = HEIGHTS[w];
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(t => localStorage.setItem("structured-ai-theme", t), theme);
      /* Deterministic shots: no transitions/animations mid-flight, no blinking caret. */
      await page.evaluateOnNewDocument(() => {
        const apply = () => {
          const root = document.head || document.documentElement;
          if (!root || root.querySelector("style[data-visual-freeze]")) return true;
          const style = document.createElement("style");
          style.setAttribute("data-visual-freeze", "1");
          style.textContent = "*,*::before,*::after{animation-duration:0s !important;transition-duration:0s !important;caret-color:transparent !important}";
          root.appendChild(style);
          return true;
        };
        if (!apply()) document.addEventListener("DOMContentLoaded", apply, { once: true });
      });
      const wide = w >= 768;
      await page.setViewport({ width: w, height: h, isMobile: !wide, hasTouch: !wide, deviceScaleFactor: 1 });
      const errs = []; page.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); }); page.on("pageerror", e => errs.push("PAGEERR " + String(e.message || e).slice(0, 200)));
      const audit = () => page.evaluate(() => {
        const W = window.innerWidth; const o = { hOverflow: document.documentElement.scrollWidth > W + 1, offRight: [], smallTargets: [], tinyText: 0, tinyEl: [], clipped: 0, clippedEl: [] };
        const inHScroll = el => { let p = el.parentElement; while (p && p !== document.body) { const c = getComputedStyle(p); if ((c.overflowX === "auto" || c.overflowX === "scroll") && p.scrollWidth > p.clientWidth + 2) return true; p = p.parentElement; } return false; };
        for (const e of document.querySelectorAll("body *")) { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
          if (!r.width || !r.height || s.visibility === "hidden" || s.display === "none" || s.opacity === "0" || e.closest(".visually-hidden")) continue;
          if (r.right > W + 2 && r.left < W && !inHScroll(e) && o.offRight.length < 8) o.offRight.push(String(e.id || e.className || e.tagName).slice(0, 40) + ":" + Math.round(r.right));
          if (e.matches("button,a[href],[role=button],input,select,textarea") && (r.height < 44 || r.width < 44) && r.top < innerHeight && r.bottom > 0 && o.smallTargets.length < 20) o.smallTargets.push(((e.innerText || e.getAttribute("aria-label") || e.id || "").trim().slice(0, 20)) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
          if (e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(s.fontSize) > 0 && parseFloat(s.fontSize) < 12 && r.top < innerHeight && !e.closest(".terminal-host,.xterm")) { if (o.tinyEl.length < 8) o.tinyEl.push(String(e.id || e.className || e.tagName).slice(0, 50) + '|' + parseFloat(s.fontSize) + 'px|' + (e.innerText || '').trim().slice(0, 30)); o.tinyText++; }
          if ((s.textOverflow === "ellipsis" || s.overflow === "hidden") && e.scrollWidth > e.clientWidth + 2 && e.innerText && e.innerText.trim() && !(e.getAttribute("title") || e.getAttribute("aria-label"))) { if (o.clippedEl.length < 8) o.clippedEl.push(String(e.id || e.className || e.tagName).slice(0, 50) + '|' + (e.innerText || '').trim().slice(0, 40) + '|title=' + (e.getAttribute('title') || e.getAttribute('aria-label') || '')); o.clipped++; }
        } return o; });
      const shot = async name => { const file = `${theme}-${w}-${name}.png`; await sleep(900); await page.screenshot({ path: path.join(OUT, file) }); const a = await audit(); report.push({ file, theme, width: w, ...a, errors: errs.splice(0) }); };
      for (const [n, u] of PAGES) { await page.goto(B + u, { waitUntil: "load" }); await shot(n); }
      /* Q7-6: phones keep the bottom-tab clicks; at >=768px the console uses the
         desktop side nav, so the mobile tab selectors do not exist — capture the
         console once as console-wide instead of forcing clicks that cannot work. */
      if (!wide) { for (const [n, sel] of CLICKS) { await page.goto(B + "/console?token=" + TOKEN, { waitUntil: "load" }); await sleep(1200); try { await page.click(sel, { timeout: 4000 }); } catch (e) { report.push({ file: `${theme}-${w}-${n}.png`, clickErr: String(e.message || e).slice(0, 120) }); } await shot(n); } }
      else { await page.goto(B + "/console?token=" + TOKEN, { waitUntil: "load" }); await shot("console-wide"); }
      await page.close();
    } }
    fs.writeFileSync(path.join(OUT, "_audit.json"), JSON.stringify(report, null, 1));
    const bad = report.filter(r => r.hOverflow || (r.errors && r.errors.length) || r.tinyText > 0);
    console.log(`captured ${report.length} shots; pages with overflow/errors/tiny-text: ${bad.length}`);
    for (const b of bad.slice(0, 20)) console.log(" -", b.file, JSON.stringify({ hOverflow: b.hOverflow, tinyText: b.tinyText, smallTargets: (b.smallTargets || []).length, errors: b.errors }));
  } finally { await browser.close(); await web.close(); await new Promise(r => model.close(r)); await removeTempDirs(runtime, WS, DH); }
}
main().catch(e => { console.error(e); process.exit(1); });
