"use strict";

/*
|--------------------------------------------------------------------------
| Chat scrolling in a real browser
|--------------------------------------------------------------------------
|
| happy-dom (the UI suite) has no layout: scrollHeight and scrollTop are
| always 0 there, so "the chat follows its newest message, but not while
| the reader has scrolled up" can only be checked in a real browser.
|
|   new turns keep the chat at its bottom
|   a reader who scrolled up is not pulled down by a new turn
|   back at the bottom, it follows again
|   a long unbroken line does not widen the page (no sideways scroll)
|
| Needs puppeteer-core and a Chrome or Chromium (CHROME_PATH, or a usual
| install path; CHROME_ARGS adds flags). Without them it checks only the
| rule itself (stickToBottom on plain numbers) and says the browser part
| was skipped; CI installs both in its "Real browser" job
| (p0-regression.yml).
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

function findBrowser() {

    const candidates = [
        process.env.CHROME_PATH,
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    ].filter(Boolean);

    return candidates.find(file => fs.existsSync(file)) || null;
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

/* no browser here: the rule the browser part exercises, on plain numbers */
async function ruleOnly(reason) {

    console.log(`  skip chat scrolling in a real browser: ${reason}`);

    /* the CI job that installs a browser must not pass on this fallback */
    if (process.env.REQUIRE_BROWSER === "1") {
        console.log(`  FAIL REQUIRE_BROWSER=1 but ${reason}`);
        process.exit(1);
    }

    const { pathToFileURL } = require("url");
    const { stickToBottom } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "web", "public", "app", "dom.js")).href);
    const chat = top => ({
        scrollHeight: 2000,
        clientHeight: 500,
        scrollTop: top,
        addEventListener() {}
    });

    assert.equal(stickToBottom.before(chat(1500)), true, "at the bottom");
    assert.equal(stickToBottom.before(chat(1460)), true, "within 48px of it");
    assert.equal(stickToBottom.before(chat(0)), false, "scrolled up to read");
    const reading = chat(1000);
    assert.equal(stickToBottom.before(reading), false, "an initially scrolled-up reader stays put");
    stickToBottom.after(reading, false);
    assert.equal(reading.scrollTop, 1000, "an initial reading position is preserved");

    const followed = chat(1500);
    followed.scrollHeight = 2600;
    stickToBottom.after(followed, true);
    assert.equal(followed.scrollTop, 2600, "a reader at the bottom follows the new entry");

    const left = chat(0);
    stickToBottom.after(left, false);
    assert.equal(left.scrollTop, 0, "a reader who scrolled up stays put");

    console.log("  ok   the follow-the-bottom rule (browser part skipped)");
    console.log("\n1/1 checks passed");
    process.exit(0);
}

if (!puppeteer || !executablePath) {
    ruleOnly(!puppeteer ? "puppeteer-core is not installed" : "no Chrome or Chromium found (set CHROME_PATH)").catch(error => {
        console.error(error);
        process.exit(1);
    });
    return;
}

const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const WORKSPACE = temp("browser-ws-");
const DATA_HOME = temp("browser-data-");

Object.assign(process.env, {
    WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0",
    MAX_EMPTY_FINAL_NUDGES: "0", ENDPOINT_MAIN_MODEL: "test-model", AGENT_APPROVAL: "auto", RUN_SNAPSHOTS: "false"
});

const REPO = path.resolve(__dirname, "..", "..");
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

/* a long answer to every task, so a few turns overflow the chat */
const model = http.createServer((req, res) => {

    let raw = "";

    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
        const messages = JSON.parse(raw || "{}").messages || [];
        const task = String([...messages].reverse().find(message => message.role === "user" && !String(message.content).startsWith("{"))?.content || "");
        const body = task.includes("[wide]")
            ? `unbroken: ${"x".repeat(600)}`
            : Array.from({ length: 30 }, (_, index) => `${index + 1}. a line of the answer to "${task}"`).join("\n");
        const content = JSON.stringify({ version: "1.0", action: "final", tool_calls: null, delegations: null, data: null, error: null, response: { type: "text", content: body } });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
    });
});


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const web = createServer(runtime, { apiRateLimit: 100000 });
    const address = await web.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;

    const api = async (method, url, body) => {
        const response = await fetch(`${base}${url}`, {
            method,
            headers: { "content-type": "application/json", authorization: `Bearer ${web.token}` },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return response.json();
    };

    const answers = state => state.messages.filter(message => message.role === "assistant").length;

    const runTask = async task => {
        const before = answers(await api("GET", "/api/state"));
        await api("POST", "/api/tasks", { task });
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            const state = await api("GET", "/api/state");
            if (state.status !== "running" && answers(state) > before) return;
            await new Promise(done => setTimeout(done, 80));
        }
        throw new Error(`timed out running ${task}`);
    };

    const browser = await puppeteer.launch({
        executablePath,
        dumpio: process.env.CHROME_DUMPIO === "1",
        /* CHROME_HEADLESS=shell for chrome-headless-shell builds */
        headless: process.env.CHROME_HEADLESS === "shell" ? "shell" : true,
        /* CHROME_ARGS: extra flags a trimmed-down Chromium needs (--single-process ...) */
        args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", ...String(process.env.CHROME_ARGS || "").split(" ").filter(Boolean)]
    });

    try {

        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.goto(`${base}/console?token=${encodeURIComponent(web.token)}`, { waitUntil: "load" });
        await page.waitForSelector("#chat", { visible: true });

        /* #chat is the scroll container used by the console controller. */
        const scroll = () => page.$eval("#chat", chat => ({
            top: Math.round(chat.scrollTop),
            gap: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
            overflow: chat.scrollHeight > chat.clientHeight + 10
        }));
        const bubbles = () => page.$$eval("#chat .bubble", nodes => nodes.length);
        const settle = async count => {
            await page.waitForFunction(expected => document.querySelectorAll("#chat .bubble").length >= expected, { timeout: 10000 }, count);
            await new Promise(done => setTimeout(done, 150));
        };

        await test("new turns keep the chat at its bottom", async () => {
            for (const task of ["first task", "second task", "third task", "fourth task"]) {
                const before = await bubbles();
                await runTask(task);
                await settle(before + 2);
            }
            const position = await scroll();
            assert.ok(position.overflow, "four long answers overflow the chat");
            assert.ok(position.gap <= 48, `at the bottom (gap ${position.gap}px)`);
        });

        await test("a reader who scrolled up is not pulled down by a new turn", async () => {
            await page.$eval("#chat", chat => { chat.scrollTop = 0; });
            await new Promise(done => setTimeout(done, 100));
            const before = await bubbles();
            await runTask("fifth task");
            await settle(before + 2);
            const position = await scroll();
            assert.ok(position.top <= 10, `still where the reader left it (scrollTop ${position.top})`);
        });

        await test("back at the bottom, it follows again", async () => {
            await page.$eval("#chat", chat => { chat.scrollTop = chat.scrollHeight; });
            await new Promise(done => setTimeout(done, 100));
            const before = await bubbles();
            await runTask("sixth task");
            await settle(before + 2);
            const position = await scroll();
            assert.ok(position.gap <= 48, `at the bottom again (gap ${position.gap}px)`);
        });

        await test("a long unbroken line does not widen the page", async () => {
            const before = await bubbles();
            await runTask("seventh task [wide]");
            await settle(before + 2);
            const widths = await page.evaluate(() => ({
                page: document.documentElement.scrollWidth,
                view: document.documentElement.clientWidth,
                chat: document.getElementById("chat").scrollWidth - document.getElementById("chat").clientWidth
            }));
            assert.ok(widths.page <= widths.view + 1, `the page does not scroll sideways (${widths.page} > ${widths.view})`);
            assert.ok(widths.chat <= 1, `nor does the chat (${widths.chat}px)`);
        });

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
