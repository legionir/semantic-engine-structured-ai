"use strict";

/*
|--------------------------------------------------------------------------
| Home chat layout on phones in a real browser (HC-7)
|--------------------------------------------------------------------------
|
| happy-dom has no layout, so the Home chat's phone layout is measured in
| Chrome at 360, 390 and 412 px wide (touch, coarse pointer):
|
|   the message box takes at least 60% of the composer row
|   nothing scrolls sideways (page and chat column)
|   every visible control in the chat is at least 44 x 44 px
|   the starter suggestions do not push the composer up: it sits where it
|   sits without them and where it sits in a conversation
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
const WIDTHS = [360, 390, 412];
const HEIGHT = 780;
const TAP_MIN = 44;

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

/* no browser here: the CSS rule the browser part measures */
function ruleOnly(reason) {

    console.log(`  skip home chat layout in a real browser: ${reason}`);

    if (process.env.REQUIRE_BROWSER === "1") {
        console.log(`  FAIL REQUIRE_BROWSER=1 but ${reason}`);
        process.exit(1);
    }

    const css = fs.readFileSync(path.join(REPO, "web", "public", "styles", "home.css"), "utf8");
    assert.match(css, /\.chat-composer \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto;/, "the message box takes the free column");
    console.log("  ok   the composer's grid gives the message box the free column (browser part skipped)");
    console.log("\n1/1 checks passed");
    process.exit(0);
}

if (!puppeteer || !executablePath) {
    ruleOnly(!puppeteer ? "puppeteer-core is not installed" : "no Chrome or Chromium found (set CHROME_PATH)");
    return;
}

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const WORKSPACE = temp("browser-home-ws-");
const DATA_HOME = temp("browser-home-data-");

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

/* the direct chat's model: a short plain answer */
const model = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ model: "test-model", choices: [{ message: { role: "assistant", content: "A short answer." } }] }));
    });
});


/* everything measured in one pass, in the page */
function measure() {

    const rect = node => node.getBoundingClientRect();
    const shown = node => {
        const box = rect(node);
        const style = getComputedStyle(node);
        return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };
    const panel = document.getElementById("homePanelChat");
    const composer = panel.querySelector(".chat-main > .chat-composer");
    const input = composer.querySelector(".chat-input");
    const main = panel.querySelector(".chat-main");
    const controls = [...panel.querySelectorAll("button, a[href], textarea, select, input:not([type=hidden]), [role=button]")]
        .filter(shown)
        .map(node => ({ what: `${node.tagName.toLowerCase()}.${String(node.className).replace(/ /g, ".")} "${(node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 30)}"`, width: rect(node).width, height: rect(node).height }));

    return {
        composer: { top: rect(composer).top, bottom: rect(composer).bottom, width: rect(composer).width },
        input: rect(input).width,
        page: { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth },
        main: { scroll: main.scrollWidth, client: main.clientWidth },
        suggestions: !!panel.querySelector(".chat-suggestions") && shown(panel.querySelector(".chat-suggestions")),
        controls
    };
}


function checkLayout(width, numbers) {

    const share = numbers.input / numbers.composer.width;
    assert.ok(share >= 0.6, `${width}px: the message box is ${(share * 100).toFixed(0)}% of the composer (needs 60%)`);
    assert.ok(numbers.page.scroll <= numbers.page.client + 1, `${width}px: the page scrolls sideways (${numbers.page.scroll} > ${numbers.page.client})`);
    assert.ok(numbers.main.scroll <= numbers.main.client + 1, `${width}px: the chat column scrolls sideways (${numbers.main.scroll} > ${numbers.main.client})`);

    const small = numbers.controls.filter(control => control.width < TAP_MIN - 0.5 || control.height < TAP_MIN - 0.5);
    assert.deepStrictEqual(small.map(control => `${control.what} ${Math.round(control.width)}x${Math.round(control.height)}`), [], `${width}px: targets under ${TAP_MIN}px`);
}


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;

    const api = async (method, url) => (await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${web.token}` } })).json();
    const clearChats = async () => {
        for (const chat of (await api("GET", "/api/chats")).chats || []) await api("DELETE", `/api/chats/${encodeURIComponent(chat.id)}`);
    };

    const browser = await puppeteer.launch({
        executablePath,
        dumpio: process.env.CHROME_DUMPIO === "1",
        headless: process.env.CHROME_HEADLESS === "shell" ? "shell" : true,
        args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", ...String(process.env.CHROME_ARGS || "").split(" ").filter(Boolean)]
    });

    try {

        for (const width of WIDTHS) {

            /* no chat to reopen: the empty state with its suggestions */
            await clearChats();
            /* a fresh profile per width: no "last chat" to reopen */
            const context = await browser.createBrowserContext();
            const page = await context.newPage();
            await page.setViewport({ width, height: HEIGHT, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
            await page.goto(`${base}/?tab=chat&token=${encodeURIComponent(web.token)}`, { waitUntil: "load" });
            await page.waitForSelector("#homePanelChat .chat-main > .chat-composer .chat-input", { visible: true });

            await test(`${width}px, empty chat: message box >= 60%, no sideways scroll, targets >= 44px`, async () => {
                await page.waitForSelector("#homePanelChat .chat-suggestions .s-chip", { visible: true });
                const numbers = await page.evaluate(measure);
                assert.ok(numbers.suggestions, "the starter suggestions are shown");
                checkLayout(width, numbers);
            });

            await test(`${width}px: the suggestions do not push the composer up`, async () => {
                const withChips = await page.evaluate(measure);
                await page.$eval("#homePanelChat .chat-suggestions", node => { node.style.display = "none"; });
                const without = await page.evaluate(measure);
                await page.$eval("#homePanelChat .chat-suggestions", node => { node.style.display = ""; });
                assert.ok(Math.abs(withChips.composer.top - without.composer.top) <= 1,
                    `the composer moved from ${without.composer.top} to ${withChips.composer.top} with the suggestions`);
                assert.ok(withChips.composer.bottom <= HEIGHT + 1, "the composer is on screen");
            });

            await test(`${width}px, in a conversation: same composer place, same rules`, async () => {
                const empty = await page.evaluate(measure);
                await page.type("#homePanelChat .chat-input", "hello there");
                await page.$eval("#homePanelChat .chat-composer", form => form.requestSubmit());
                await page.waitForFunction(() => document.querySelectorAll("#homePanelChat .chat-message.assistant .bubble").length >= 1
                    && document.querySelector("#homePanelChat .chat-tool.send"), { timeout: 10000 });
                const talking = await page.evaluate(measure);
                assert.ok(!talking.suggestions, "no suggestions in a conversation");
                assert.ok(Math.abs(talking.composer.top - empty.composer.top) <= 1,
                    `the composer sits at ${talking.composer.top} in a conversation and ${empty.composer.top} with the suggestions`);
                checkLayout(width, talking);
            });

            await context.close();
        }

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
