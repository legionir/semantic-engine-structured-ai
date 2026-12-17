"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const catalog = require("../../agent/os/Catalog");
const card = require("../../docs/agent-os/example-card.json");

const first = "Getting started";
const second = "Console";
const action = (verb, title) => `button[aria-label="${verb} ${title}"]`;
const panel = title => `.os-window:has(${action("Close", title)})`;
const task = title => `#os-taskbar [data-window-title="${title}"]`;

async function checkWindowManager(browser, base, token, store, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await page.waitForSelector("#os-apps button:nth-child(2)");
        const active = () => page.$eval(".os-window.is-active h2", node => node.textContent);
        const rect = selector => page.$eval(selector, node => node.getBoundingClientRect().toJSON());
        const z = title => page.$eval(panel(title), node => Number(getComputedStyle(node).zIndex));
        const frontAt = point => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".os-window")?.querySelector("h2")?.textContent, point);
        const focus = async title => { await page.focus(task(title)); await page.keyboard.press("Enter"); };
        async function overlapFront() {
            const a = await rect(panel(first));
            const b = await rect(panel(second));
            return frontAt({ x: (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2, y: (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2 });
        }
        await page.click("#os-apps button:first-child");
        await page.click("#os-apps button:nth-child(2)");
        assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => new Set(nodes.map(node => node.id)).size), 2);
        assert.equal(await active(), second);
        assert.ok(await z(second) > await z(first));
        assert.equal(await overlapFront(), second);
        await focus(first);
        assert.equal(await active(), first);
        assert.ok(await z(first) > await z(second));
        assert.equal(await overlapFront(), first);
        const rightEdge = await rect(panel(second));
        await page.mouse.click(rightEdge.right - 8, rightEdge.top + 92);
        assert.equal(await active(), second, "pointer focus raises the previously rear panel");
        assert.equal(await overlapFront(), second);
        await focus(first);
        await page.reload({ waitUntil: "load" });
        await page.waitForSelector(panel(first));
        assert.equal(await overlapFront(), first);
        assert.equal(await active(), first, "the restored active window is also the restored frontmost one");
        assert.equal(await page.$eval(task(first), node => node.getAttribute("aria-current")), "true");
        if (out) await page.screenshot({ path: path.join(out, "agent-os-window-stack.png"), captureBeyondViewport: false });

        const work = await rect("#os-windows");
        const untouched = await rect(panel(second));
        const inBounds = async () => {
            const area = await rect("#os-windows");
            const current = await rect(panel(first));
            assert.ok(current.left >= area.left && current.top >= area.top && current.right <= area.right + 1 && current.bottom <= area.bottom + 1);
            return current;
        };
        const title = await rect(`${panel(first)} .os-title h2`);
        await page.mouse.move(title.x + 10, title.y + 7);
        await page.mouse.down();
        await page.mouse.move(work.left - 55, Math.max(1, work.top - 38), { steps: 9 });
        await page.mouse.up();
        const moved = await inBounds();
        assert.ok(moved.x - work.x <= 1 && moved.y - work.y <= 1, "drag from the title clamps to the desktop origin");
        const resize = await rect(`${panel(first)} .os-resize`);
        await page.mouse.move(resize.x + 20, resize.y + 20);
        await page.mouse.down();
        await page.mouse.move(work.right - 1, work.bottom + 40, { steps: 9 });
        await page.mouse.up();
        const grown = await inBounds();
        assert.ok(grown.width > moved.width && grown.height > moved.height);
        await page.focus(`${panel(first)} .os-resize`);
        await page.keyboard.down("Shift");
        try { await page.keyboard.press("ArrowLeft"); }
        finally { await page.keyboard.up("Shift"); }
        const sized = await inBounds();
        assert.ok(sized.width < grown.width);
        await page.click(action("Maximize", first));
        const maximized = await inBounds();
        assert.equal(Math.round(maximized.width), Math.round(work.width));
        await page.click(action("Minimize", first));
        assert.equal(await page.$eval(panel(first), node => node.hidden), true);
        assert.equal(await active(), second);
        await focus(first);
        assert.equal(await page.$eval(panel(first), node => node.classList.contains("is-max")), true);
        await page.click(action("Restore", first));
        assert.deepEqual(await rect(panel(first)), sized);
        assert.deepEqual(await rect(panel(second)), untouched);
        await page.click(action("Close", first));
        await page.click(action("Close", second));

        const installed = `#os-cards [data-card-id="card:${card.id}"]`;
        await page.waitForSelector(installed);
        await page.click(installed);
        await page.waitForSelector(action("Close", card.name));
        await page.click(action("Close", card.name));
        assert.equal(await page.$(panel(card.name)), null);
        assert.ok(catalog.list(store).some(entry => entry.id === card.id && entry.version === card.version), "closing a window did not uninstall the package");
        await page.click(installed);
        await page.waitForSelector(action("Close", card.name));
    } finally { await context.close(); }
}

module.exports = { checkWindowManager };
