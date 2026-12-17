"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const catalog = require("../../agent/os/Catalog");
const sample = require("../../docs/agent-os/example-card.json");

async function checkLauncher(browser, base, store, token, out, limited) {
    const card = { ...sample, id: "sample.launch-check", name: "Launch check fixture" };
    const metadata = { actor: "fixture", correlationId: "launcher-acceptance" };
    catalog.register(store, card, metadata);
    const context = await browser.createBrowserContext();
    const scoped = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820 });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const search = async (target, term) => target.$eval("#os-search", (box, text) => {
            box.value = text;
            box.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }, term);
        const row = async text => (await page.waitForFunction(wanted => [...document.querySelectorAll("#os-cards button")]
            .find(button => button.textContent === wanted), {}, text)).asElement();
        await search(page, card.name);
        const stale = await row(card.name);
        catalog.setEnabled(store, card, false, metadata);
        await stale.click();
        assert.equal(await (await row(`${card.name} (disabled)`)).evaluate(node => node.disabled), true);
        assert.equal(await page.$(`[aria-label="Close ${card.name}"]`), null);
        assert.match(await page.$eval("#os-card-status", node => node.textContent), /cannot open: disabled/);
        catalog.setEnabled(store, card, true, metadata);
        await search(page, card.id);
        const fresh = await row(card.name);
        const verified = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === card.id);
        await fresh.focus();
        await page.keyboard.press("Enter");
        assert.equal((await verified).status(), 200);
        await page.waitForSelector(`[aria-label="Close ${card.name}"]`);
        assert.equal(await page.$eval(".os-window.is-active .os-pane p", node => node.textContent), card.view.body);
        await page.click(`[aria-label="Close ${card.name}"]`);

        await page.setRequestInterception(true);
        const incompatible = "Other renderer fixture";
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname === "/api/agent-os/v1/cards" && url.searchParams.get("q") === incompatible) {
                return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ schemaVersion: 1,
                    nextOffset: null, notesEnabled: true, cards: [{ id: "sample.other-renderer", name: incompatible, status: "installed",
                        kind: "not-a-desktop-card", body: "This fixture body must not render" }] }) });
            }
            return request.continue();
        });
        await search(page, incompatible);
        const unsupported = await row(`${incompatible} (incompatible with Desktop)`);
        assert.equal(await unsupported.evaluate(node => node.disabled), true);
        assert.equal(await page.$(".os-window"), null);
        if (out) await page.screenshot({ path: path.join(out, "agent-os-launcher-incompatible.png"), captureBeyondViewport: false });

        const scopedPage = await scoped.newPage();
        await scopedPage.goto(`${base}/desktop.html?token=${limited}`, { waitUntil: "load" });
        await scopedPage.waitForSelector("#os-projects .os-project-open");
        await search(scopedPage, "prj-logbook");
        assert.deepEqual(await scopedPage.$$eval("#os-projects .os-project-open", buttons => buttons.map(button => button.textContent)), ["Logbook"]);
        await search(scopedPage, "prj-calendar");
        assert.deepEqual(await scopedPage.$$eval("#os-projects .os-project-open", buttons => buttons.map(button => button.textContent)), []);
        const forbidden = await fetch(`${base}/api/agent-os/v1/cards?q=${card.id}`, { headers: { authorization: `Bearer ${limited}` } });
        assert.equal(forbidden.status, 403);
        assert.doesNotMatch(await forbidden.text(), /Launch check fixture|sample.launch-check/);
    } finally {
        await context.close();
        await scoped.close();
        catalog.remove(store, card, metadata);
    }
}

module.exports = { checkLauncher };
