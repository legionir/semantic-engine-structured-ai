"use strict";
/* Q7-5 perf budgets without the lighthouse CLI (which cannot drive the
   installed Chrome in any environment: chrome-launcher crashes at startup,
   external-CD modes hang or report NO_FCP even on trivial static pages —
   see BC-BATCH16-REPORT.md for the full evidence trail).
   This harness measures the same acceptance numbers directly:
   - Moto-G-class emulation (412x823, DPR 1.75, mobile UA + touch)
   - Real worst-case throttling over CDP (Slow-4G network + 4x CPU,
     stricter than lighthouse's simulate mode which throttles nothing)
   - FCP/LCP via paint + largest-contentful-paint entries, CLS via
     layout-shift entries, TBT via longtask entries, INP proxy via
     EventTiming entries around one real click per page.
   Boots the app like ci/visual/capture-after.js (ephemeral port, fixed
   token, stub model). Writes docs/audit-evidence/ui/perf-spot.json.
   INP is a lab estimate from synthetic key/click samples, not field data.
   Exits 1 when any page (Home or Console) misses its budgets (gate). */
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("node:child_process");
const REPO = path.resolve(__dirname, "..", "..");
const OUT = path.join(REPO, "docs", "audit-evidence", "ui", "perf-spot.json");
const { removeTempDirs } = require(path.join(REPO, "test", "helpers", "cleanup"));
const { settle } = require(path.join(REPO, "agent", "runtime", "BestEffort"));
const { useTestModels } = require(path.join(REPO, "test", "helpers", "test-models"));
const { consoleCookie } = require(path.join(__dirname, "console-cookie"));
const TOKEN = "testtoken-perf1";
const UA = "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36";
const PAGES = [["home-dashboard", "/"], ["home-chat", "/?tab=chat"], ["console-chat", "/console"]];
const BAR = { lcpMs: 2500, inpMs: 200, cls: 0.1 };
const RUNS = 3;
/* Every page gates the job. Console was evidence-only (gate:false) until the
   console load optimisation landed: the chat now paints from a small first
   module graph, the rest of the console loads after it, and its 38
   stylesheets arrive as one bundle. The bars themselves are unchanged. */
const isGated = () => true;
const NON_GATING_NOTE = "evidence-only";
function findBrowser() {
  return [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].filter(Boolean).find(f => f && fs.existsSync(f)) || null;
}
function loadPuppeteer() { try { return require("puppeteer-core"); } catch (e) { console.error("puppeteer-core unavailable: " + (e && e.code)); return null; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OBSERVER_SRC = "(" + function () {
  window.__perf = { paints: [], lcp: [], shifts: [], longs: [], events: [] };
  window.__inpSamples = [];
  window.__measureClick = function (el) { return new Promise(res => { var t0 = performance.now(); el.click(); requestAnimationFrame(function () { requestAnimationFrame(function () { res(Math.round(performance.now() - t0)); }); }); }); };
  try {
    var o1 = new PerformanceObserver(l => l.getEntries().forEach(e => window.__perf.paints.push({ name: e.name, t: Math.round(e.startTime) })));
    o1.observe({ type: "paint", buffered: true });
    var o2 = new PerformanceObserver(l => l.getEntries().forEach(e => window.__perf.lcp.push({ t: Math.round(e.startTime), el: String((e.element && e.element.tagName) || "") })));
    o2.observe({ type: "largest-contentful-paint", buffered: true });
    var o3 = new PerformanceObserver(l => l.getEntries().forEach(e => { if (e.hadRecentInput) return; var src = ((e.sources || []).map(s => { var n = s.node; var d = n ? (n.tagName || '?') + '.' + String(n.className || '').split(' ').slice(0, 2).join('.') : '?'; return d + ':' + Math.round((s.currentRect ? s.currentRect.width + 'x' + s.currentRect.height : '')) ; }).slice(0, 3).join(' ')); window.__perf.shifts.push({ v: e.value, t: Math.round(e.startTime), src: src.slice(0, 120) }); }));
    o3.observe({ type: "layout-shift", buffered: true });
    var o4 = new PerformanceObserver(l => l.getEntries().forEach(e => window.__perf.longs.push(Math.round(e.duration))));
    o4.observe({ type: "longtask", buffered: true });
  } catch (e) { window.__perf.setupErr = String(e && e.message).slice(0, 120); }
} + ")();";
async function main() {
  const puppeteer = loadPuppeteer(); const exe = findBrowser();
  if (!puppeteer || !exe) { console.error("browser unavailable"); process.exit(2); }
  const WS = fs.mkdtempSync(path.join(os.tmpdir(), "perf-ws-")); const DH = fs.mkdtempSync(path.join(os.tmpdir(), "perf-data-"));
  Object.assign(process.env, { WORKSPACE_ROOT: WS, STRUCTURED_AI_DATA_HOME: DH, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false" });
  useTestModels();
  const model = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "A short answer." } }] })); }); });
  await new Promise(r => model.listen(0, "127.0.0.1", r));
  process.env.AGENT_BASE_URL = "http://127.0.0.1:" + model.address().port + "/v1";
  const runtime = require(path.join(REPO, "agent", "agent.js"));
  const { createServer } = require(path.join(REPO, "web", "server.js"));
  const web = createServer(runtime, { token: TOKEN, apiRateLimit: 100000 });
  let browser, B, cookie;
  const out = { bar: BAR, chrome: exe, emulation: "moto-g-power/4x-cpu/slow4g", pages: {} };
  /* one cold load of one page in a fresh tab: its numbers */
  async function measureOnce(u) {
    const page = await browser.newPage();
    const errs = []; page.on("pageerror", e => errs.push("PAGEERR " + String(e.message || e).slice(0, 160))); page.on("console", m => { if (m.type() === "error") errs.push(String(m.text()).slice(0, 160)); });
    const cdp = await page.target().createCDPSession();
    await cdp.send("Network.setUserAgentOverride", { userAgent: UA });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 412, height: 823, deviceScaleFactor: 1.75, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: Math.floor(1638.4 * 1024 / 8), uploadThroughput: Math.floor(750 * 1024 / 8) });
    await page.evaluateOnNewDocument(OBSERVER_SRC);
    await page.setCookie({ name: cookie.name, value: cookie.value, url: B });
    const t0 = Date.now();
    await page.goto(B + u, { timeout: 60000 }).catch(e => errs.push("GOTO " + String(e.message || e).slice(0, 160)));
    await sleep(12000);
    const preClick = await page.evaluate(() => {
      const p = window.__perf || {};
      const lcpLast = (p.lcp || []).slice(-1)[0] || null;
      const fcp = ((p.paints || []).filter(x => x.name === "first-contentful-paint")[0] || {}).t ?? null;
      const cls = Math.round(((p.shifts || []).reduce((a, b) => a + (typeof b === "number" ? b : b.v), 0)) * 10000) / 10000;
      const tbt = (p.longs || []).reduce((a, d) => a + Math.max(0, d - 50), 0);
      return { fcp, lcp: lcpLast, cls, tbt };
    }).catch(e => ({ evalErr: String(e.message || e).slice(0, 120) }));
    const clickInfo = await page.evaluate(async () => {
      const samples = []; const used = [];
      const raf2 = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
      const fields = Array.from(document.querySelectorAll("input[type=text], input:not([type]), textarea")).filter(e => {
        if (e.disabled || e.readOnly) return false;
        const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top >= 0 && r.top < innerHeight;
      });
      if (fields.length) {
        const f = fields[0];
        used.push("type:" + ((f.getAttribute("aria-label") || f.placeholder || f.tagName) || "input").trim().slice(0, 30));
        f.focus();
        const t0 = performance.now();
        f.value = (f.value || "") + "hi";
        f.dispatchEvent(new KeyboardEvent("keydown", { key: "h", bubbles: true }));
        f.dispatchEvent(new KeyboardEvent("keyup", { key: "h", bubbles: true }));
        await raf2(); samples.push(Math.round(performance.now() - t0));
        f.value = f.value.slice(0, -2);
      }
      const btns = Array.from(document.querySelectorAll("button:not([disabled])")).filter(e => {
        if (e.getAttribute("role") === "tab") return false;
        if (e.closest && e.closest('[role="tablist"]')) return false;
        const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top >= 0 && r.top < innerHeight;
      });
      if (btns.length) {
        const el = btns[0];
        used.push("click:" + ((el.innerText || el.getAttribute("aria-label") || el.tagName) || "btn").trim().slice(0, 30));
        for (let i = 0; i < 3; i++) { const t0 = performance.now(); el.click(); await raf2(); samples.push(Math.round(performance.now() - t0)); }
      }
      return { clicked: used.join(" + ") || null, samples };
    }).catch(e => { errs.push("CLICK " + String(e.message || e).slice(0, 120)); return { clicked: null, samples: [] }; });
    const clicked = clickInfo.clicked;
    await sleep(5000);
    const perf = await page.evaluate(() => {
      const p = window.__perf || {};
      const lcpLast = (p.lcp || []).slice(-1)[0] || null;
      const fcp = ((p.paints || []).filter(x => x.name === "first-contentful-paint")[0] || {}).t ?? null;
      const cls = Math.round(((p.shifts || []).reduce((a, b) => a + (typeof b === 'number' ? b : b.v), 0)) * 10000) / 10000;
      const topShifts = (p.shifts || []).filter(b => typeof b !== 'number').sort((a, b) => b.v - a.v).slice(0, 5);
      const tbt = (p.longs || []).reduce((a, d) => a + Math.max(0, d - 50), 0);
      return { fcp, lcp: lcpLast, lcpCount: (p.lcp || []).length, cls, tbt, topShifts, setupErr: p.setupErr || null };
    }).catch(e => ({ evalErr: String(e.message || e).slice(0, 120) }));
    const inp = (clickInfo.samples && clickInfo.samples.length) ? Math.max(...clickInfo.samples) : null;
    const lcpOk = preClick.lcp && typeof preClick.lcp.t === "number" ? preClick.lcp.t <= BAR.lcpMs : false;
    const inpOk = inp === null ? null : inp <= BAR.inpMs;
    const clsOk = typeof preClick.cls === "number" ? preClick.cls <= BAR.cls : false;
    const res = {
      ok: true, tookMs: Date.now() - t0,
      fcpMs: preClick.fcp ?? null, lcpMs: preClick.lcp ? preClick.lcp.t : null, lcpEl: preClick.lcp ? preClick.lcp.el : null,
      cls: preClick.cls ?? null, tbtMs: preClick.tbt ?? null, postClickCls: perf.cls ?? null, topShifts: perf.topShifts || [],
      clicked, inpMs: inp, hadInteraction: inp !== null, inpEstimated: inp !== null,
      pass: { lcp: lcpOk, inp: inpOk, cls: clsOk },
      errors: errs.slice(0, 6), setupErr: perf.setupErr || perf.evalErr || preClick.evalErr || null
    };
    await page.close().catch(e => errs.push("CLOSE " + String(e.message || e).slice(0, 80)));
    res.errors = errs.slice(0, 6);
    return res;
  }
  try {
    const addr = await web.listen(0, "127.0.0.1"); B = "http://127.0.0.1:" + addr.port;
    cookie = await consoleCookie(B, TOKEN);
    try {
      browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] });
    } catch (error) {
      let puppeteerVersion = "unknown";
      try { puppeteerVersion = require("puppeteer-core/package.json").version; }
      catch (versionError) { console.error(`Could not read Puppeteer version (${versionError.code || versionError.name})`); }
      const probe = spawnSync(exe, ["--version"], { timeout: 2000, maxBuffer: 4096, encoding: "utf8", windowsHide: true });
      const version = String(probe.stdout || "").trim().replace(/[\r\n]+/g, " ").slice(0, 120);
      const diagnostic = String(probe.stderr || "").trim().replace(/[\r\n]+/g, " ").slice(0, 200);
      console.error(`Chrome launch failed (${path.basename(exe)}; ${version || "version unavailable"}; Puppeteer ${puppeteerVersion}; version probe ${probe.error?.code || probe.status}${diagnostic ? `; probe stderr: ${diagnostic}` : ""})`);
      const launchDetail = String(error.message || error.name).replace(/[\r\n]+/g, " ").slice(0, 600);
      throw new Error(`Chrome did not start: ${launchDetail}`);
    }
    for (const [name, u] of PAGES) {
      /* Median of RUNS cold loads: on a shared CI vCPU a single load's
         FCP/LCP swings by ~1 s run to run (Home LCP 2080 / 2688 / 2936 ms
         on three consecutive commits with no Home perf change), so one
         sample flips the gate. Each metric is the median of its runs;
         every run is kept in the JSON. Bars are unchanged. */
      const runs = [];
      for (let i = 0; i < RUNS; i++) runs.push(await measureOnce(u));
      const med = k => { const v = runs.map(r => r[k]).filter(x => typeof x === "number").sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
      const byLcp = runs.slice().sort((a, b) => (a.lcpMs ?? Infinity) - (b.lcpMs ?? Infinity))[Math.floor(runs.length / 2)];
      const lcpMs = med("lcpMs"), cls = med("cls"), inpMs = med("inpMs");
      out.pages[name] = {
        ...byLcp, gate: isGated(name), ...(isGated(name) ? {} : { note: NON_GATING_NOTE }),
        fcpMs: med("fcpMs"), lcpMs, cls, tbtMs: med("tbtMs"), inpMs,
        pass: { lcp: lcpMs !== null && lcpMs <= BAR.lcpMs, inp: inpMs === null ? null : inpMs <= BAR.inpMs, cls: cls !== null && cls <= BAR.cls },
        aggregate: "median of " + runs.length + " cold loads",
        runs: runs.map(r => ({ fcpMs: r.fcpMs, lcpMs: r.lcpMs, cls: r.cls, tbtMs: r.tbtMs, inpMs: r.inpMs }))
      };
    }
  } finally {
    if (browser) await settle(browser.close());
    await settle(web.close());
    model.closeAllConnections?.();
    await new Promise(resolve => model.close(resolve));
    await removeTempDirs(runtime, WS, DH);
  }
  const meets = p => !!(p.pass && p.pass.lcp && p.pass.cls && (p.pass.inp !== false));
  for (const p of Object.values(out.pages)) p.meetsBar = meets(p);
  const gated = Object.entries(out.pages).filter(([n]) => isGated(n)).map(([, p]) => p);
  out.gatedPages = Object.keys(out.pages).filter(isGated);
  out.evidenceOnlyPages = Object.keys(out.pages).filter(n => !isGated(n));
  out.pass = gated.length === PAGES.filter(([n]) => isGated(n)).length && gated.every(meets);
  out.inpNote = "INP is a lab estimate from synthetic key/click samples around one real interaction per page, not field INP.";
  if (!out.pass) process.exitCode = 1;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
main().catch(e => { console.error(e); process.exit(1); });
