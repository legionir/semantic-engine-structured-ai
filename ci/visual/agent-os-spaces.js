"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { scaleText, layoutFindings } = require("./zoom-check");

async function checkSpaces(browser, base, token, width, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width, height: 820, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700 });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await page.waitForSelector("#os-apps button:nth-child(5)");
        const open = index => page.click(`#os-apps button:nth-child(${index})`);
        const list = () => page.$$eval("#os-space option", nodes => nodes.map(node => node.value));
        const selected = () => page.$eval("#os-space", node => node.value);
        const choose = id => page.select("#os-space", `space-${id}`);
        const message = () => page.$eval("#os-space-status", node => node.textContent);
        const target = title => `#os-taskbar button[data-window-title="${title}"]`;
        const rowId = title => page.$eval(target(title), node => node.getAttribute("aria-controls"));
        const visible = () => page.$$eval(".os-window:not([hidden]) h2", nodes => nodes.map(node => node.textContent));
        const add = () => page.click("#os-add-space");
        const remove = () => page.click("#os-remove-space");
        const focusInSelector = () => page.$eval("#os-space", node => document.activeElement === node);
        await page.click("#os-space-tools summary");
        assert.equal(await page.$eval("#os-remove-space", node => node.disabled), true);
        await add();
        await add();
        assert.equal(await selected(), "space-3");
        assert.equal(await message(), "Created Desktop 3.");
        assert.deepEqual(await list(), ["space-1", "space-2", "space-3"]);
        await choose(1);
        await open(1);
        const welcome = await rowId("Getting started");
        await page.focus("#os-move");
        await page.select("#os-move", "space-3");
        assert.equal(await focusInSelector(), true, "moving the last window leaves a keyboard focus target");
        assert.equal(await message(), "Moved Getting started to Desktop 3. It is still available in the taskbar.");
        assert.equal(await selected(), "space-1");
        assert.deepEqual(await visible(), []);
        await choose(3);
        assert.deepEqual(await visible(), ["Getting started"]);
        assert.equal(await rowId("Getting started"), welcome);
        await open(2);
        const shell = await rowId("Console");
        if (width >= 700) await page.click('button[aria-label="Maximize Console"]');
        await page.click('button[aria-label="Minimize Console"]');
        await choose(2);
        await open(5);
        assert.deepEqual(await visible(), ["System"]);
        await choose(3);
        assert.deepEqual(await visible(), ["Getting started"]);
        await remove();
        assert.equal(await selected(), "space-1");
        assert.equal(await focusInSelector(), true);
        assert.equal(await message(), "Removed Desktop 3. Moved 2 windows to Desktop 1.");
        assert.deepEqual(await list(), ["space-1", "space-2"]);
        assert.deepEqual(await visible(), ["Getting started"]);
        assert.equal(await rowId("Getting started"), welcome);
        assert.equal(await rowId("Console"), shell);
        assert.equal(await page.$eval(`${target("Console")} .os-task-state`, node => node.textContent), "Desktop 1 · Minimized");
        if (width === 360) {
            await page.evaluate(scaleText, 2);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const findings = await page.evaluate(layoutFindings);
            assert.deepEqual({ overflow: findings.hOverflow, clipped: findings.clipped, offRight: findings.offRight },
                { overflow: false, clipped: [], offRight: [] });
        }
        if (out) {
            await page.$eval("#os-space-tools", node => node.scrollIntoView({ block: "center" }));
            await page.screenshot({ path: path.join(out, `agent-os-desktops-${width}.png`), captureBeyondViewport: false });
        }
        await page.click(target("Console"));
        assert.deepEqual(await visible(), ["Getting started", "Console"]);
        if (width >= 700) assert.equal(await page.$eval(`#${shell}`, node => node.classList.contains("is-max")), true);
        await choose(2);
        assert.deepEqual(await visible(), ["System"]);
        await add();
        assert.equal(await selected(), "space-3");
        assert.deepEqual(await visible(), []);
        await remove();
        assert.equal(await message(), "Removed Desktop 3.");
        await add();
        await add();
        await add();
        await add();
        assert.equal(await page.$eval("#os-add-space", node => node.disabled), true);
        assert.deepEqual(await list(), ["space-1", "space-2", "space-3", "space-4", "space-5", "space-6"]);
        await choose(1);
        assert.equal(await page.$eval("#os-remove-space", node => node.disabled), true);
        await page.reload({ waitUntil: "load" });
        await page.waitForSelector(target("Console"));
        assert.equal(await selected(), "space-1");
        assert.deepEqual(await list(), ["space-1", "space-2", "space-3", "space-4", "space-5", "space-6"]);
        assert.deepEqual((await visible()).sort(), ["Console", "Getting started"]);
    } finally { await context.close(); }
}

module.exports = { checkSpaces };
