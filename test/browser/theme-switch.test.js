"use strict";

/*
|--------------------------------------------------------------------------
| Theme switch in a real browser (UI-6.1 / B1)
|--------------------------------------------------------------------------
|
| The console in Chrome: Settings → Appearance → Theme switches Light and
| Dark while the modal is open, and every surface measured (the page, the
| header, the modal, a settings card and row, a hub chip, the logos) then
| has exactly the computed colours a fresh load in that theme gives — no
| surface keeps the old theme's colour, before or after the modal closes.
| The page background is the theme's own --s-bg from tokens.css, and only
| the theme's own logo is displayed.
|
| Same requirements as chat-scroll.test.js: puppeteer-core and a Chrome or
| Chromium (CHROME_PATH; CHROME_HEADLESS=shell for a headless-shell
| build). Without them only the CSS rule is checked, unless
| REQUIRE_BROWSER=1 (the "Real browser" CI job), which fails instead.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");
const { useTestModels } = require("../helpers/test-models");

const REPO = path.resolve(__dirname, "..", "..");
const STYLES = path.join(REPO, "web", "public", "styles");

function findBrowser() {

    return [
        process.env.CHROME_PATH,
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    ].filter(Boolean).find(file => fs.existsSync(file)) || null;
}

function loadPuppeteer() {

    for (const name of ["puppeteer-core", "puppeteer"]) {
        try {
            return require(name);
        } catch {
            /* not installed: try the next */
        }
    }

    return null;
}

const puppeteer = loadPuppeteer();
const executablePath = findBrowser();

/* no browser here: the CSS rule the browser part checks for real */
function ruleOnly(reason) {

    console.log(`  skip theme switch in a real browser: ${reason}`);

    if (process.env.REQUIRE_BROWSER === "1") {
        console.log(`  FAIL REQUIRE_BROWSER=1 but ${reason}`);
        process.exit(1);
    }

    const css = fs.readFileSync(path.join(STYLES, "brand.css"), "utf8");
    assert.match(css, /html:not\(\[data-theme="light"\]\) \.brand-logo-light,\s*html\[data-theme="light"\] \.brand-logo-dark \{ display: none; \}/);
    console.log("  ok   brand.css shows only the theme's own logo (browser part skipped)");
    console.log("\n1/1 checks passed");
    process.exit(0);
}

if (!puppeteer || !executablePath) {
    ruleOnly(!puppeteer ? "puppeteer-core is not installed" : "no Chrome or Chromium found (set CHROME_PATH)");
    return;
}

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const WORKSPACE = temp("browser-theme-ws-");
const DATA_HOME = temp("browser-theme-data-");

Object.assign(process.env, {
    WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0",
    AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false"
});
useTestModels();

const results = [];

async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


/* --s-bg of the dark (first :root) and light blocks of tokens.css, as rgb() */
function tokenBg() {

    const css = fs.readFileSync(path.join(STYLES, "tokens.css"), "utf8");
    const light = css.slice(css.indexOf(':root[data-theme="light"]'));
    const hex = block => block.match(/--s-bg:\s*(#[0-9a-fA-F]{6})/)[1];
    const rgb = value => `rgb(${[1, 3, 5].map(at => parseInt(value.slice(at, at + 2), 16)).join(", ")})`;

    return { dark: rgb(hex(css)), light: rgb(hex(light)) };
}


/* the colours of every surface measured, in the page */
function surfaces() {

    const props = ["backgroundColor", "color", "borderTopColor", "boxShadow"];
    const pick = (name, node) => {
        if (!node) return [name, null];
        const style = getComputedStyle(node);
        return [name, Object.fromEntries(props.map(prop => [prop, style[prop]]))];
    };
    const modal = document.querySelector(".settings-modal");

    return Object.fromEntries([
        pick("html", document.documentElement),
        pick("body", document.body),
        pick("header", document.querySelector(".bar")),
        pick("modal", modal),
        pick("card", modal && modal.querySelector(".group-card")),
        pick("row", modal && modal.querySelector(".setting[data-key]")),
        pick("chip", modal && modal.querySelector(".settings-hub-chip")),
        pick("theme row", modal && modal.querySelector('[data-key="THEME"]')),
        ["logos", [...document.querySelectorAll(".brand-home img")].map(img => `${img.getAttribute("src")}:${getComputedStyle(img).display}`)]
    ]);
}


/* what differs, surface by surface, so a failure names the stale ones */
function stale(actual, wanted) {

    return Object.keys(wanted).flatMap(name => JSON.stringify(actual[name]) === JSON.stringify(wanted[name]) ? []
        : [`${name}: ${JSON.stringify(actual[name])} (fresh load: ${JSON.stringify(wanted[name])})`]);
}


async function main() {

    const model = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "ok" } }] }));
        });
    });
    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const url = `http://127.0.0.1:${address.port}/console?token=${encodeURIComponent(web.token)}`;

    const browser = await puppeteer.launch({
        executablePath,
        dumpio: process.env.CHROME_DUMPIO === "1",
        headless: process.env.CHROME_HEADLESS === "shell" ? "shell" : true,
        args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", ...String(process.env.CHROME_ARGS || "").split(" ").filter(Boolean)]
    });

    const expected = tokenBg();

    /* a page in one theme, with Settings open on its hub */
    const open = async (context, theme) => {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 900 });
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        await page.evaluateOnNewDocument(choice => {
            if (choice) localStorage.setItem("structured-ai-theme", choice);
        }, theme);
        await page.goto(url, { waitUntil: "load" });
        await page.waitForSelector("#chat", { visible: true });
        await page.waitForFunction(() => document.getElementById("settingsButton") && window.StructuredAiTheme);
        await page.waitForFunction(() => {
            document.getElementById("settingsButton").click();
            return document.querySelector(".settings-modal");
        }, { polling: 100, timeout: 10000 });
        await page.waitForSelector('.settings-modal [data-key="THEME"] [role="radio"]', { visible: true, timeout: 10000 });
        return page;
    };
    const choose = (page, label) => page.$$eval('.settings-modal [data-key="THEME"] [role="radio"]', (buttons, wanted) => {
        buttons.find(button => button.textContent.trim() === wanted).click();
    }, label);
    const settled = (page, theme) => page.waitForFunction(wanted =>
        document.documentElement.dataset.theme === wanted &&
        document.querySelector('.settings-modal [data-key="THEME"] [aria-checked="true"]')?.textContent.trim().toLowerCase() === wanted &&
        /* the colour transitions have run: what is measured is where they end */
        document.getAnimations().filter(animation => animation instanceof CSSTransition).every(animation => animation.playState !== "running"), { timeout: 5000, polling: 50 }, theme);
    const closeModal = page => page.evaluate(() => {
        const close = [...document.querySelectorAll(".settings-modal button")].find(button => button.textContent.trim() === "Close");
        close.click();
    });

    try {
        const fresh = {};
        for (const theme of ["dark", "light"]) {
            const context = await browser.createBrowserContext();
            const page = await open(context, theme);
            fresh[theme] = await page.evaluate(surfaces);
            await closeModal(page);
            await page.waitForFunction(() => !document.querySelector(".settings-modal") &&
                document.getAnimations().filter(animation => animation instanceof CSSTransition).every(animation => animation.playState !== "running"), { timeout: 5000, polling: 50 });
            fresh[`${theme}:closed`] = await page.evaluate(surfaces);
            await context.close();
        }

        await test("each theme paints the page with its own --s-bg and shows only its own logo", () => {
            assert.equal(fresh.dark.body.backgroundColor, expected.dark);
            assert.equal(fresh.light.body.backgroundColor, expected.light);
            assert.notEqual(fresh.dark.modal.backgroundColor, fresh.light.modal.backgroundColor, "the modal surface differs between themes");
            assert.deepEqual(fresh.dark.logos, ["/assets/brand/light-logo.webp:none", "/assets/brand/dark-logo.webp:block"]);
            assert.deepEqual(fresh.light.logos, ["/assets/brand/light-logo.webp:block", "/assets/brand/dark-logo.webp:none"]);
        });

        const context = await browser.createBrowserContext();
        const page = await open(context, "dark");

        await test("Settings → Theme → Light: every surface takes the light colours a fresh load has", async () => {
            await choose(page, "Light");
            await settled(page, "light");
            assert.deepStrictEqual(stale(await page.evaluate(surfaces), fresh.light), []);
        });

        await test("and back to Dark: nothing keeps a light colour", async () => {
            await choose(page, "Dark");
            await settled(page, "dark");
            assert.deepStrictEqual(stale(await page.evaluate(surfaces), fresh.dark), []);
        });

        await test("Light again, then the modal closes: the page under it is light too", async () => {
            await choose(page, "Light");
            await settled(page, "light");
            await closeModal(page);
            await page.waitForFunction(() => !document.querySelector(".settings-modal") &&
                document.getAnimations().filter(animation => animation instanceof CSSTransition).every(animation => animation.playState !== "running"), { timeout: 5000, polling: 50 });
            assert.deepStrictEqual(stale(await page.evaluate(surfaces), fresh["light:closed"]), []);
            assert.equal(await page.evaluate(() => localStorage.getItem("structured-ai-theme")), "light", "the choice is kept");
        });

        await context.close();
    } finally {
        await browser.close();
        await web.close();
        await new Promise(resolve => model.close(resolve));
        await removeTempDirs(runtime, WORKSPACE, DATA_HOME);
    }

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} browser checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
