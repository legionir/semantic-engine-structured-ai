/* W4-7/B1 spot check: axe on the Schedules dialog + New-job form, light + dark.
   Boots the app like ci/visual/capture-after.js (ephemeral port, fixed token,
   stub model) and writes docs/audit-evidence/ui/axe-schedules.json. */
"use strict";
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const REPO = path.resolve(__dirname, "..", "..");
const OUT = path.join(REPO, "docs", "audit-evidence", "ui", "axe-schedules.json");
const { removeTempDirs } = require(path.join(REPO, "test", "helpers", "cleanup"));
const { useTestModels } = require(path.join(REPO, "test", "helpers", "test-models"));
const TOKEN = "testtoken-axe1";
const THEMES = ["light", "dark"];
function findBrowser() {
  return [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].filter(Boolean).find(f => f && fs.existsSync(f)) || null;
}
function loadPuppeteer() { const missed = []; for (const n of ['puppeteer-core', 'puppeteer']) { try { return require(n); } catch (e) { missed.push(n); } } if (missed.length) console.error('puppeteer candidates not installed: ' + missed.join(', ')); return null; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const puppeteer = loadPuppeteer(); const exe = findBrowser();
  if (!puppeteer || !exe) { console.error("browser unavailable"); process.exit(2); }
  const axeSrc = require("axe-core").source;
  const WS = fs.mkdtempSync(path.join(os.tmpdir(), "axe-ws-")); const DH = fs.mkdtempSync(path.join(os.tmpdir(), "axe-data-"));
  Object.assign(process.env, { WORKSPACE_ROOT: WS, STRUCTURED_AI_DATA_HOME: DH, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false" });
  useTestModels();
  const model = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "ok" } }] })); }); });
  await new Promise(r => model.listen(0, "127.0.0.1", r));
  process.env.AGENT_BASE_URL = "http://127.0.0.1:" + model.address().port + "/v1";
  const runtime = require(path.join(REPO, "agent", "agent.js"));
  const { createServer } = require(path.join(REPO, "web", "server.js"));
  const web = createServer(runtime, { token: TOKEN, apiRateLimit: 100000 });
  const addr = await web.listen(0, "127.0.0.1"); const B = "http://127.0.0.1:" + addr.port;
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] });
  const out = {};
  try {
    for (const theme of THEMES) {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(t => localStorage.setItem("structured-ai-theme", t), theme);
      await page.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
      await page.goto(B + "/console?token=" + TOKEN, { waitUntil: "load" });
      await sleep(1200);
      await page.evaluate(() => document.getElementById("schedulesButton")?.scrollIntoView({ block: "nearest" }));
      await sleep(400);
      await page.evaluate(() => document.getElementById("schedulesButton")?.click());
      await sleep(1200);
      const newJob = await page.evaluate(() => {
        const btns = [...document.querySelectorAll("button")];
        const b = btns.find(x => x.textContent.trim() === "New job");
        if (b) b.click();
        return !!b;
      });
      await sleep(1200);
      await page.evaluate(axeSrc + ";window.__axeBadge='injected';");
      const res = await page.evaluate(async () => await axe.run(document, { resultTypes: ["violations"] }));
      out[theme] = { newJobFound: newJob, violations: res.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, targets: v.nodes.slice(0, 5).map(n => n.target.join(" ")) })) };
      const bad = out[theme].violations.filter(v => v.impact === "critical" || v.impact === "serious");
      console.log(theme + ": newJob=" + newJob + " violations=" + res.violations.length + " serious+critical=" + bad.length);
      for (const v of bad) console.log("  " + v.impact + " " + v.id + " x" + v.nodes);
      await page.close();
    }
    fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
    console.log("wrote " + OUT);
    const bad = Object.values(out).flatMap(theme => theme.violations.filter(v => v.impact === "critical" || v.impact === "serious"));
    if (bad.length > 0) {
        console.error(`axe gate: ${bad.length} serious/critical violations`);
        process.exitCode = 1;
    }
  } finally { await browser.close(); await web.close(); await new Promise(r => model.close(r)); await removeTempDirs(runtime, WS, DH); }
}
main().catch(e => { console.error(e); process.exit(1); });
