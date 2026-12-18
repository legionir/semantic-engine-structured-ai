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
        let injected = false;
        page.on("request", request => {
            const url = new URL(request.url());
            if (!injected && url.pathname === "/api/agent-os/v1/cards" && url.searchParams.get("q") === incompatible) {
                injected = true;
                return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ schemaVersion: 1,
                    nextOffset: null, notesEnabled: true, cards: [{ id: "sample.other-renderer", name: incompatible, version: "1.0.0", status: "installed",
                        kind: "not-a-desktop-card", body: "This fixture body must not render" }] }) });
            }
            return request.continue();
        });
        await search(page, incompatible);
        await page.waitForFunction(() => document.querySelector("#os-card-status")?.textContent === "Installed cards couldn’t load.");
        assert.equal(injected, true, "the fixture reaches the current SDK contract");
        assert.equal(await page.$("#os-cards button"), null, "an unknown renderer never becomes a launch target");
        assert.equal(await page.$(".os-window"), null);
        if (out) await page.screenshot({ path: path.join(out, "agent-os-launcher-incompatible.png"), captureBeyondViewport: false });
        const retry = await page.waitForFunction(() => [...document.querySelectorAll("#os-catalog button")]
            .find(button => button.textContent === "Retry loading cards" && !button.hidden && !button.disabled));
        await retry.asElement().click();
        await page.waitForFunction(() => document.querySelector("#os-card-status")?.textContent === "No installed cards or widgets match.");
        await search(page, card.id);
        await row(card.name);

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
