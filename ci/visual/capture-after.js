"use strict";
/* B+C/F0-5 baseline capture (puppeteer; playwright is not installed on this host). */
/* Boots the app on an ephemeral port with a fixed token, screenshots home + */
/* console routes at 360x800 / 390x844 / 412x915 in light + dark, runs the DOM */
/* audit (overflow, small targets, tiny text, clipped labels, console errors) */
/* and writes PNGs + _audit.json + report to docs/audit-evidence/screenshots/after. */
const assert = require("assert");
const { WIDTHS, THEMES, PAGE_NAMES, NARROW_TABS, WIDE_TABS, expectedShots } = require("./shot-manifest");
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
const HEIGHTS = { 360: 800, 390: 844, 412: 915, 768: 1024, 1440: 900 };
function findBrowser() {
  return [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].filter(Boolean).find(f => f && fs.existsSync(f)) || null; // existsSync returns false (never throws) for missing paths
}
/* optional peer: neither package is a dependency, so missing module is a normal skip, not an error. */
function loadPuppeteer() { for (const n of ["puppeteer-core", "puppeteer"]) { try { return require(n); } catch { /* not installed: fall through to null */ } } return null; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGE_ROUTES = {
  "home-dashboard": "/?",
  "home-chat": "/?tab=chat&",
  "home-projects": "/?tab=projects&",
  "console-chat": "/console?"
};
const TAB_SELECTORS = { "console-terminal": "#tabTerminal", "console-files": "#tabFiles", "console-more": "#tabMore" };
const PAGES = PAGE_NAMES.map(name => [name, PAGE_ROUTES[name] + "token=" + TOKEN]);
const CLICKS = NARROW_TABS.map(name => [name, TAB_SELECTORS[name]]);
/* The terminal tab is ready once its session is connected and the shell
   prompt has been drawn (the connection starts "idle", so waiting for idle
   never ended). xterm draws rows as DOM text; the prompt is "$ ". */
async function waitTerminal(page) {
  await page.waitForFunction(() => document.querySelector(".terminal-connection")?.classList.contains("connected"), { timeout: 20000 });
  await page.waitForFunction(() => {
    const rows = document.querySelector(".xterm-rows");
    const text = rows ? rows.textContent : "";
    const ready = text.includes("$");
    if (!ready) { window.__visualRows = null; return false; }
    /* stable for two polls: no more output on the way */
    const same = window.__visualRows === text; window.__visualRows = text; return same;
  }, { timeout: 20000, polling: 150 });
}
async function main() {
  const puppeteer = loadPuppeteer(); const exe = findBrowser();
  if (!puppeteer || !exe) { console.error("browser unavailable"); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  /* Deterministic shots: fixed workspace paths. mkdtempSync appends a random
     suffix that the terminal prompt and empty-state labels echo, so every run
     would differ. Fixed directories (emptied first) render identically. */
  const WS = path.join(os.tmpdir(), "visual-ws"); const DH = path.join(os.tmpdir(), "visual-data");
  for (const dir of [WS, DH]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
  /* Deterministic terminal: a plain POSIX sh with a fixed prompt. bash -i
     reads the runner's rc files and prints user@<vm-hostname>, which is
     different on every hosted runner. */
  const shell = ["/bin/sh", "/usr/bin/sh"].find(f => fs.existsSync(f));
  if (shell) Object.assign(process.env, { SHELL: shell, PS1: "$ " });
  delete process.env.ENV;
  Object.assign(process.env, { TZ: "UTC", WORKSPACE_ROOT: WS, STRUCTURED_AI_DATA_HOME: DH, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false" });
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
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-lcd-text", "--font-render-hinting=none", "--lang=en-US", "--hide-scrollbars"] });
  const report = [];
  try {
    for (const theme of THEMES) { for (const w of WIDTHS) {
      const h = HEIGHTS[w];
      const page = await browser.newPage();
      /* Deterministic shots: the greeting and every clock label follow the
         browser's zone, so the frozen instant must read the same hour on
         every machine. */
      await page.emulateTimezone("UTC");
      await page.evaluateOnNewDocument(t => localStorage.setItem("structured-ai-theme", t), theme);
      /* Deterministic shots: freeze the wall clock. Relative-time labels
         ("3s ago"), process runtimes and countdowns would otherwise differ
         run to run by the seconds the capture itself takes. Server-side time
         is untouched (only the page's Date is replaced), and timers still
         fire — everything just reads the same instant. */
      await page.evaluateOnNewDocument(() => {
        const FIXED = new Date("2026-06-15T12:00:00.000Z").getTime();
        const RealDate = Date;
        class FrozenDate extends RealDate {
          constructor(...args) { super(...(args.length ? args : [FIXED])); }
          static now() { return FIXED; }
        }
        FrozenDate.UTC = RealDate.UTC;
        FrozenDate.parse = RealDate.parse;
        window.Date = FrozenDate;
      });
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
      /* Deterministic shots: fixed sleeps race async data (widget loads,
         event streams, pty connect). Wait until loading placeholders are
         gone, then normalize volatile text right before the screenshot. */
      const FIXED_ISO = new Date("2026-06-15T12:00:00.000Z").toISOString();
      const FIXED_EPOCH_S = Math.floor(new Date("2026-06-15T12:00:00.000Z").getTime() / 1000);
      await page.setRequestInterception(true);
      page.on("request", req => {
        const url = req.url();
        const match = url.match(/\/api\/dashboard\/widgets\/([^/?]+)\/data/);
        if (!match) { req.continue().catch(err => console.error("visual request continue failed:", err.message)); return; }
        const id = decodeURIComponent(match[1]);
        const body = id === "bitcoin"
          ? { ok: true, values: [67234, 2.14, FIXED_EPOCH_S], fetched_at: FIXED_ISO }
          : id === "weather"
            ? { ok: true, values: [18, 0, 17, 62, 12], fetched_at: FIXED_ISO }
            : { ok: true, values: [], rows: [], fetched_at: FIXED_ISO };
        req.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(err => console.error("visual stub respond failed:", err.message));
      });
      const ready = async () => {
        try {
          await page.waitForFunction(() => !document.querySelector('.widget-values[aria-hidden="true"], .widget-list[aria-hidden="true"], .empty.loading'), { timeout: 8000 });
          /* the console's first data (health chip, /api/system's sandbox
             banner) lands after its ~130 modules; a cold first load could
             be shot before it. Wait for the health chip, then for the
             network to settle (event streams stay open: allow two). */
          await page.waitForFunction(() => { const chip = document.getElementById("gatewayHealth"); return !chip || chip.textContent.trim() !== "—"; }, { timeout: 8000 });
          await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000, concurrency: 2 });
        } catch (err) {
          console.error("visual ready wait timed out:", err.message);
        }
      };
      const normalize = async () => {
        try {
          await page.evaluate(() => {
        /* OS pids differ every run and the app echoes them (process meta,
           terminal status). Canvases have no text nodes, so xterm output
           is untouched: only DOM text is rewritten, deterministically. */
        const skip = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "OPTION"]);
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
          if (!node.parentNode || skip.has(node.parentNode.tagName)) continue;
          if (/\bpid \d+\b/.test(node.nodeValue)) node.nodeValue = node.nodeValue.replace(/\bpid \d+\b/g, "pid 4242");
        }
          });
        } catch (err) {
          console.error("visual normalize failed:", err.message);
        }
      };
      const shot = async name => { const file = `${theme}-${w}-${name}.png`; await sleep(900); await ready(); await normalize(); await page.screenshot({ path: path.join(OUT, file) }); const a = await audit(); report.push({ file, theme, width: w, ...a, errors: errs.splice(0) }); };
      for (const [n, u] of PAGES) { await page.goto(B + u, { waitUntil: "load" }); await shot(n); }
      /* Q7-6: phones keep the bottom-tab clicks; at >=768px the console uses the
         desktop side nav, so the mobile tab selectors do not exist — capture the
         console once as console-wide instead of forcing clicks that cannot work. */
      if (!wide) {
        for (const [name, selector] of CLICKS) {
          await page.goto(B + "/console?token=" + TOKEN, { waitUntil: "load" });
          await sleep(1200);
          await page.waitForSelector(selector, { visible: true, timeout: 4000 });
          await page.click(selector);
          if (name === "console-terminal") {
            await waitTerminal(page);
            await page.evaluate(() => document.activeElement?.blur());
          }
          await shot(name);
        }
      } else {
        await page.goto(B + "/console?token=" + TOKEN, { waitUntil: "load" });
        await shot(WIDE_TABS[0]);
      }
      await page.close();
    } }
    assert.deepEqual(report.map(item => item.file).sort(), [...expectedShots].sort(), "capture must produce each expected shot once");
    fs.writeFileSync(path.join(OUT, "_audit.json"), JSON.stringify(report, null, 1));
    const bad = report.filter(r => r.hOverflow || (r.errors && r.errors.length) || r.tinyText > 0);
    console.log(`captured ${report.length} shots; pages with overflow/errors/tiny-text: ${bad.length}`);
    for (const b of bad.slice(0, 20)) console.log(" -", b.file, JSON.stringify({ hOverflow: b.hOverflow, tinyText: b.tinyText, smallTargets: (b.smallTargets || []).length, errors: b.errors }));
  } finally { await browser.close(); await web.close(); await new Promise(r => model.close(r)); await removeTempDirs(runtime, WS, DH); }
}
main().catch(e => { console.error(e); process.exit(1); });
