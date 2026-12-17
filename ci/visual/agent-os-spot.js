"use strict";

const assert = require("assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const catalog = require("../../agent/os/Catalog");
const card = require("../../docs/agent-os/example-card.json");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");

const primary = "test-agent-os-fixture-primary-long";
const limited = "test-agent-os-fixture-scoped-long";
const ids = ["prj-logbook", "prj-calendar"];

async function fixtures(base) {
    for (const [i, name] of ["Logbook", "Calendar"].entries()) {
        const result = await fetch(`${base}/api/projects`, { method: "POST", headers: {
            "authorization": `Bearer ${primary}`, "content-type": "application/json"
        }, body: JSON.stringify({ id: ids[i], name, folder: `sample-${i}`, createIfMissing: true, autoStart: false }) });
        assert.equal(result.status, 201, await result.text());
    }
}

async function desktop(browser, base, width, height, image) {
    const page = await browser.newPage();
    const desktopUrl = `${base}/desktop.html`;
    await page.setViewport({ width, height, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(desktopUrl, { waitUntil: "load" });
    await page.waitForSelector("#consoleLogin:not([hidden])");
    assert.equal(await page.$("#os-apps button"), null);
    await page.goto(`${desktopUrl}?token=${limited}`, { waitUntil: "load" });
    await page.waitForSelector("#os-projects button");
    assert.deepEqual(await page.$$eval("#os-projects button", nodes => nodes.map(node => node.textContent)), ["Logbook"]);
    assert.equal(new URL(page.url()).searchParams.has("token"), false);
    const initialTheme = await page.$eval("#os-theme", node => node.getAttribute("aria-label"));
    await page.click("#os-theme");
    assert.notEqual(await page.$eval("#os-theme", node => node.getAttribute("aria-label")), initialTheme);
    await page.type("#os-search", "Logbook");
    assert.equal(await page.$("#os-apps button"), null);
    await page.click("#os-projects button");
    assert.equal(await page.$eval(".os-pane a", node => node.getAttribute("href")), "/console?project=prj-logbook");
    await page.$eval("#os-search", input => { input.value = ""; input.dispatchEvent(new InputEvent("input", { bubbles: true })); });
    await page.click("#os-apps button:first-child");
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 2);
    const current = ".os-window.is-active";
    if (width >= 700) {
        const bounds = selector => page.$eval(selector, node => node.getBoundingClientRect().toJSON());
        const initial = await bounds(current);
        const frame = await bounds(`${current} .os-title h2`);
        await page.mouse.move(frame.x + 10, frame.y + 8);
        await page.mouse.down();
        await page.mouse.move(frame.x + 140, frame.y + 48, { steps: 5 });
        await page.mouse.up();
        const moved = await bounds(current);
        assert.ok(moved.x > initial.x && moved.y > initial.y);
        await page.focus(`${current} .os-resize`);
        await page.keyboard.press("ArrowRight");
        assert.ok((await bounds(current)).width > moved.width);
        await page.click(`${current} .os-max`);
        assert.equal(Math.round((await bounds(current)).width), Math.round((await bounds("#os-windows")).width));
        await page.click(`${current} .os-max`);
    }
    await page.click('[aria-label="Minimize Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 1);
    await page.click('#os-taskbar [aria-label="Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (image) await page.screenshot({ path: image, fullPage: true });
    await page.click('[aria-label="Close Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 1);
    assert.deepEqual(errors, []);
    await page.close();
}

async function installedCard(browser, base, image) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        await page.goto(`${base}/desktop.html?token=${primary}`, { waitUntil: "load" });
        await page.waitForSelector("#os-cards button");
        assert.deepEqual(await page.$$eval("#os-cards button", nodes => nodes.map(node => node.textContent)), ["Welcome Card"]);
        await page.click("#os-cards button");
        assert.equal(await page.$eval(".os-window .os-pane p", node => node.textContent), card.view.body);
        assert.equal(await page.$(".os-window .os-pane a"), null);
        if (image) await page.screenshot({ path: image, fullPage: true });
    } finally {
        await context.close();
    }
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]);
    const executable = findBrowser();
    assert.ok(puppeteer && executable, "Desktop browser smoke requires the same optional puppeteer-core and Chrome as the other browser gates.");
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [limited]: { allowedProjects: [ids[0]], permissions: ["project:read"] } });
    const app = await bootApp(primary);
    const store = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-browser-cards-"));
    try {
        process.env.AGENT_OS_DECLARATIVE_CATALOG = store;
        catalog.register(store, card, { actor: "fixture", correlationId: "browser-card" });
        await fixtures(app.base);
        // A fresh context per size also checks the unauthenticated entry point.
        for (const [name, width, height] of [["wide", 1280, 820], ["phone", 390, 844]]) {
            const browser = await launch(puppeteer, executable);
            try {
                await desktop(browser, app.base, width, height, out && path.join(out, `agent-os-${name}.png`));
                if (name === "wide") await installedCard(browser, app.base, out && path.join(out, "agent-os-card.png"));
            }
            finally { await browser.close(); }
        }
        console.log("Agent OS desktop: sign-in gate, scope, search, windows, keyboard and phone layout passed.");
    } finally {
        await app.close();
        fs.rmSync(store, { recursive: true, force: true });
    }
}
main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
