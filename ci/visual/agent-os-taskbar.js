"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { scaleText, layoutFindings } = require("./zoom-check");

async function checkTaskbar(browser, base, token, width, out) {
    const context = await browser.createBrowserContext();
    const welcome = "Getting started";
    const consoleApp = "Console";
    const task = title => `#os-taskbar button[data-window-title="${title}"]`;
    const pin = title => `#os-pins button[aria-label="Open pinned ${title}"]`;
    try {
        const page = await context.newPage();
        await page.setViewport({ width, height: 820, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700 });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await page.waitForSelector("#os-apps button:nth-child(2)");
        const entries = () => page.$$eval("#os-taskbar button", nodes => nodes.map(node => ({
            title: node.querySelector(".os-task-name")?.textContent,
            state: node.querySelector(".os-task-state")?.textContent,
            active: node.getAttribute("aria-current") === "true",
            listed: node.getClientRects().length > 0,
            panel: Boolean(document.getElementById(node.getAttribute("aria-controls"))?.matches("article:not([hidden])"))
        })));
        const openButtons = title => page.$$eval("#os-apps button", (nodes, name) => nodes.filter(node => node.textContent === name).length, title);
        const space = () => page.$eval("#os-space", node => node.value);
        const empty = () => page.$eval("#os-taskbar p", node => node.textContent);
        const entry = (title, state, active, panel) => ({ title, state, active, listed: true, panel });
        const key = async title => { await page.focus(task(title)); await page.keyboard.press("Enter"); };
        const focused = title => page.$eval(task(title), node => node.getAttribute("aria-controls") === document.activeElement.id);
        assert.equal(await empty(), "No open windows");

        await page.click("#os-apps button:first-child");
        await page.click(".os-window.is-active .os-pin-control");
        await page.click("#os-space-tools summary");
        await page.click("#os-add-space");
        assert.equal(await space(), "space-2");
        assert.deepEqual(await entries(), [entry(welcome, "Desktop 1 · Open", false, false)]);
        assert.equal(await page.$("#os-taskbar p"), null, "an empty desktop must not claim all windows are closed");
        await page.click("#os-apps button:nth-child(2)");
        assert.deepEqual(await entries(), [entry(welcome, "Desktop 1 · Open", false, false), entry(consoleApp, "Desktop 2 · Active", true, true)]);
        assert.equal(await openButtons(welcome), 1);
        await key(welcome);
        assert.equal(await space(), "space-1");
        assert.equal(await focused(welcome), true);
        assert.deepEqual(await entries(), [entry(welcome, "Desktop 1 · Active", true, true), entry(consoleApp, "Desktop 2 · Open", false, false)]);

        await page.click(`button[aria-label="Minimize ${welcome}"]`);
        await key(consoleApp);
        assert.equal(await space(), "space-2");
        assert.equal(await focused(consoleApp), true);
        assert.deepEqual(await entries(), [entry(welcome, "Desktop 1 · Minimized", false, false), entry(consoleApp, "Desktop 2 · Active", true, true)]);
        if (width === 360) {
            await page.evaluate(scaleText, 2);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const findings = await page.evaluate(layoutFindings);
            assert.deepEqual({ overflow: findings.hOverflow, offRight: findings.offRight, clipped: findings.clipped },
                { overflow: false, offRight: [], clipped: [] });
        }
        if (out) {
            const dock = await page.$(".os-dock");
            await dock.screenshot({ path: path.join(out, `agent-os-taskbar-${width}.png`) });
        }
        await key(welcome);
        assert.equal(await focused(welcome), true);
        assert.equal(await space(), "space-1");
        assert.equal((await entries())[0].state, "Desktop 1 · Active");

        await page.click(`button[aria-label="Close ${welcome}"]`);
        assert.deepEqual(await entries(), [entry(consoleApp, "Desktop 2 · Open", false, false)]);
        assert.equal(await page.$eval(pin(welcome), node => document.activeElement === node), true);
        await page.click(pin(welcome));
        assert.equal((await entries()).filter(row => row.title === welcome && row.active).length, 1);
        await page.click(".os-window.is-active .os-pin-control");
        assert.equal(await page.$(pin(welcome)), null);
        assert.equal((await entries()).filter(row => row.title === welcome && row.active).length, 1, "unpinning must not close the running window");
        await page.click(`button[aria-label="Close ${welcome}"]`);
        await key(consoleApp);
        await page.click(`button[aria-label="Close ${consoleApp}"]`);
        assert.deepEqual(await entries(), []);
        assert.equal(await empty(), "No open windows");
        assert.equal(await openButtons(welcome), 1, "closing an unpinned window does not remove its app");
    } finally { await context.close(); }
}

module.exports = { checkTaskbar };
