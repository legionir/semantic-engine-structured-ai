"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

async function checkDesktopResilience(browser, base, token, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 360, height: 820, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
        let projectRequest, retryRequest, lists = 0;
        await page.setRequestInterception(true);
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname === "/api/projects" && !projectRequest) { projectRequest = request; return; }
            if (url.pathname === "/api/agent-os/v1/cards" && !url.searchParams.has("q")) {
                lists++;
                if (lists === 1) return request.abort("failed");
                if (lists === 2) { retryRequest = request; return; }
            }
            return request.continue();
        });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const card = '#os-cards [data-card-id="card:sample.welcome-card"]';
        await page.waitForFunction(() => document.getElementById("os-more-cards")?.textContent === "Retry loading cards");
        assert.ok(projectRequest);
        assert.equal(await page.$eval("#os-status", node => node.textContent), "Loading projects…");
        assert.equal(await page.$eval("#os-status", node => node.role), "status");
        assert.equal(await page.$eval("#os-card-status", node => node.textContent), "Installed cards couldn’t load.");
        assert.equal(await page.$("#os-projects button"), null);
        assert.equal(await page.$eval("#os-more-cards", node => node.disabled), false);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (out) await page.screenshot({ path: path.join(out, "agent-os-desktop-retry-360.png"), captureBeyondViewport: false });
        await projectRequest.continue();
        await page.waitForSelector("#os-projects .os-project-open");
        await page.focus("#os-more-cards");
        const requested = page.waitForRequest(request => new URL(request.url()).pathname === "/api/agent-os/v1/cards");
        await page.keyboard.press("Enter");
        await requested;
        await page.waitForSelector("#os-more-cards:disabled");
        assert.ok(retryRequest);
        assert.equal(await page.$(card), null);
        await retryRequest.continue();
        await page.waitForSelector(card);
        await page.waitForFunction(() => Boolean(document.activeElement?.matches("#os-cards button:not([disabled])")));
        assert.equal(await page.$eval("#os-card-status", node => node.textContent), "");
        assert.equal(await page.$eval("#os-more-cards", node => node.hidden), true);
        assert.equal(lists, 2);
        await page.focus(card);
        await page.keyboard.press("Enter");
        await page.waitForSelector('[aria-label="Close Welcome Card"]');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await context.close(); }
}

module.exports = { checkDesktopResilience };
