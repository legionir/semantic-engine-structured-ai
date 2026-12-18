"use strict";

/*--------------------------------------------------------------------------
| Shared browser harness for the route-level UI gates (Q7-1, Q7-4)
|--------------------------------------------------------------------------
| Boots the app like ci/visual/capture-after.js (ephemeral port, fixed
| token, stub model, throwaway workspace), lists every screen of the app
| (the Q7-1 "all routes" set: Home tabs, console tabs, every console
| dialog/sheet and the sign-in page) and opens one in a fresh page.
| Waits poll for a state (test/helpers/wait-for.js), never a fixed time.
|--------------------------------------------------------------------------*/

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const { removeTempDirs } = require(path.join(REPO, "test", "helpers", "cleanup"));
const { useTestModels } = require(path.join(REPO, "test", "helpers", "test-models"));
const { waitFor } = require(path.join(REPO, "test", "helpers", "wait-for"));

/* console dialogs and sheets, each opened by its button #<id>Button */
const CONSOLE_DIALOGS = [
    "agents", "approvals", "discussion", "events", "execution", "files", "history",
    "llmSettings", "logs", "mcp", "newProject", "notifications", "plan", "preview",
    "processes", "projects", "review", "schedules", "settings", "skills", "system",
    "taskChanges", "templates", "terminal", "usage", "commandPalette"
];

function screens(token) {

    const list = [
        { name: "home-dashboard", url: "/?token=" + token },
        { name: "home-chat", url: "/?tab=chat&token=" + token },
        { name: "home-projects", url: "/?tab=projects&token=" + token },
        { name: "console-login", url: "/console", signedOut: true },
        { name: "console-chat", url: "/console?token=" + token },
        { name: "console-tab-projects", url: "/console?token=" + token, click: "tabProjects" },
        { name: "console-tab-files", url: "/console?token=" + token, click: "tabFiles" },
        { name: "console-tab-more", url: "/console?token=" + token, click: "tabMore" },
        /* the desktop console (side nav) once; dialogs are checked on the phone */
        { name: "console-wide", url: "/console?token=" + token, width: 1440, height: 900 }
    ];

    for (const id of CONSOLE_DIALOGS) {
        list.push({ name: "console-" + id.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), url: "/console?token=" + token, click: id + "Button" });
    }

    return list;
}

function findBrowser() {
    return [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"]
        .filter(Boolean).find(file => fs.existsSync(file)) || null;
}

/* optional peer: not a dependency, so a missing module is a normal skip */
function loadModule(names) {
    const missed = [];
    for (const name of names) {
        try { return require(name); } catch (err) { missed.push(`${name} (${err.code || err.message})`); }
    }
    console.error("not installed: " + missed.join(", "));
    return null;
}

async function bootApp(token, { seedDataHome, terminal, distribution = REPO } = {}) {
    const servingRoot = fs.realpathSync(distribution);
    const appFile = name => {
        const selected = fs.realpathSync(path.join(servingRoot, name));
        if (!selected.startsWith(servingRoot + path.sep)) throw new Error("Fixture app module is outside the chosen distribution.");
        return selected;
    };
    const agentFile = appFile("agent/agent.js");
    const webFile = appFile("web/server.js");

    const WS = fs.mkdtempSync(path.join(os.tmpdir(), "ui-gate-ws-"));
    const DH = fs.mkdtempSync(path.join(os.tmpdir(), "ui-gate-data-"));
    Object.assign(process.env, { TZ: "UTC", WORKSPACE_ROOT: WS, STRUCTURED_AI_DATA_HOME: DH, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false" });
    seedDataHome?.(DH);
    useTestModels();

    const model = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "A short answer." } }] }));
        });
    });
    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(agentFile);
    const { createServer } = require(webFile);
    const web = createServer(runtime, { token, apiRateLimit: 100000, ...(terminal ? { terminal } : {}) });
    const addr = await web.listen(0, "127.0.0.1");

    return {
        base: `http://127.0.0.1:${addr.port}`,
        async close() {
            await web.close();
            await new Promise(resolve => model.close(resolve));
            await removeTempDirs(runtime, WS, DH);
        }
    };
}

async function launch(puppeteer, exe) {
    return puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=en-US", "--hide-scrollbars"] });
}

/* What is drawn on top: an open dialog or sheet, else the page. */
const TOP_LAYER = `(() => {
    const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const open = [...document.querySelectorAll("dialog[open], [role=dialog], [aria-modal=true], .sheet.open, .sheet[open], .modal.open")].filter(visible);
    return open.length ? open[open.length - 1] : null;
})()`;

async function settle(page) {

    /* no loading placeholders, the health chip filled, two quiet frames */
    await waitFor(() => page.evaluate(() => {
        if (document.querySelector('.widget-values[aria-hidden="true"], .widget-list[aria-hidden="true"], .empty.loading, .skeleton')) return false;
        const chip = document.getElementById("gatewayHealth");
        return !chip || chip.textContent.trim() !== "—";
    }), { label: "the page to finish loading", timeoutMs: 8000, intervalMs: 50 }).catch(err => console.error("  settle:", err.message));
    await page.waitForNetworkIdle({ idleTime: 150, timeout: 5000, concurrency: 2 }).catch(err => console.error("  network idle:", err.message));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/* Opens one screen in a fresh page. Returns { opened, page }. */
async function openScreen(browser, base, screen, { theme, width = screen.width || 360, height = screen.height || 800 }) {

    /* signed-out screens get their own cookie jar */
    const context = screen.signedOut ? await browser.createBrowserContext() : null;
    const page = await (context || browser).newPage();
    if (context) page.once("close", () => { context.close().catch(err => console.error("  context close:", err.message)); });
    const errors = [];
    page.on("pageerror", e => errors.push(String(e.message || e).slice(0, 200)));
    await page.emulateTimezone("UTC");
    /* about:blank has no storage; the app's own pages do */
    await page.evaluateOnNewDocument(t => { if (location.protocol.startsWith("http")) localStorage.setItem("structured-ai-theme", t); }, theme);
    await page.evaluateOnNewDocument(() => {
        const apply = () => {
            const root = document.head || document.documentElement;
            if (!root) return false;
            const style = document.createElement("style");
            style.textContent = "*,*::before,*::after{animation-duration:0s !important;transition-duration:0s !important;caret-color:transparent !important}";
            root.appendChild(style);
            return true;
        };
        if (!apply()) document.addEventListener("DOMContentLoaded", apply, { once: true });
    });
    const wide = width >= 768;
    await page.setViewport({ width, height, isMobile: !wide, hasTouch: !wide, deviceScaleFactor: 1 });
    await page.goto(base + screen.url, { waitUntil: "load" });
    await settle(page);

    let opened = true;

    if (screen.click) {
        const found = await page.evaluate(id => { const b = document.getElementById(id); if (b) b.click(); return !!b; }, screen.click);
        opened = found;
        if (found && !/^tab/.test(screen.click)) {
            await waitFor(() => page.evaluate(`!!${TOP_LAYER}`), { label: `${screen.name} to open`, timeoutMs: 15000, intervalMs: 50 })
                .catch(() => { opened = false; });
        }
        await settle(page);
    }

    return { page, opened, errors };
}

module.exports = { REPO, screens, findBrowser, loadModule, bootApp, launch, openScreen, settle, TOP_LAYER };
