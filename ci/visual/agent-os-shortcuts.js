"use strict";

const assert = require("assert/strict");
const path = require("path");
const catalog = require("../../agent/os/Catalog");
const example = require("../../docs/agent-os/example-card.json");
const { checkLegacyWidgets } = require("./agent-os-widgets");
const { checkProjectWorkspace } = require("./agent-os-project-workspace");
const { checkLauncher } = require("./agent-os-launcher");

async function checkShortcuts(browser, base, store, token, out, workspace) {
    const card = { ...example, id: "sample.stale-card", name: "Temporary Card" };
    const meta = { actor: "fixture", correlationId: "browser-shortcuts" };
    catalog.register(store, card, meta);
    const projectId = "prj-temporary-fixture";
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const project = await fetch(`${base}/api/projects`, { method: "POST", headers: auth,
        body: JSON.stringify({ id: projectId, name: "Temporary Project", folder: "temporary-fixture", createIfMissing: true, autoStart: false }) });
    assert.equal(project.status, 201, await project.text());
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        // Slow only the first project list. Notifications opened before it resolves
        // must populate once the separately authorized project response arrives.
        let delayed;
        await page.setRequestInterception(true);
        const gate = request => {
            if (request.url() === `${base}/api/projects` && !delayed) { delayed = request; return; }
            return request.continue();
        };
        page.on("request", gate);
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await page.waitForSelector("#os-cards button");
        assert.ok(delayed);
        await page.click('#os-apps [data-built-in="built-in:notifications"]');
        assert.equal(await page.$eval(".os-notice-center select", node => node.disabled), true);
        await delayed.continue();
        await page.waitForFunction(() => !document.querySelector(".os-notice-center select")?.disabled);
        assert.ok(await page.$eval(".os-notice-center select", node => [...node.options].some(option => option.textContent === "Temporary Project")));
        await page.click('[aria-label="Close Notifications"]');
        await page.setRequestInterception(false);
        page.off("request", gate);
        async function pin(launcher, name) {
            const item = await page.waitForFunction((selector, title) => [...document.querySelectorAll(selector)].find(node => node.textContent === title), {}, launcher, name);
            await item.asElement().click();
            await page.waitForSelector(`[aria-label="Close ${name}"]`);
            await page.click(".os-window.is-active .os-pin-control");
            await page.click(`[aria-label="Close ${name}"]`);
        }
        await pin("#os-cards button", card.name);
        await page.click(`[aria-label="Open pinned ${card.name}"]`);
        await page.waitForSelector(`[aria-label="Close ${card.name}"]`);
        await page.click(`[aria-label="Close ${card.name}"]`);
        if (await page.$("#os-pin-manager:not([open]) summary")) await page.click("#os-pin-manager summary");
        await page.click(`[aria-label="Remove shortcut for ${card.name}"]`);
        assert.ok(catalog.list(store).some(row => row.id === card.id), "unpin never removes the Registry entry");
        assert.equal(await page.$(`[aria-label="Open pinned ${card.name}"]`), null);
        await pin("#os-cards button", card.name);
        catalog.remove(store, card, meta);
        await page.click(`[aria-label="Open pinned ${card.name}"]`);
        await page.waitForFunction(() => document.getElementById("os-shortcut-status")?.textContent.startsWith("Temporary Card is no longer available"));
        assert.equal(await page.$(`[aria-label="Close ${card.name}"]`), null);
        assert.equal(await page.$$eval("#os-cards button", nodes => nodes.some(node => node.textContent === "Temporary Card")), false);
        await pin("#os-projects .os-project-open", "Temporary Project");
        assert.equal((await fetch(`${base}/api/projects/${projectId}`, { method: "DELETE", headers: auth })).status, 200);
        await page.click('[aria-label="Open pinned Temporary Project"]');
        await page.waitForFunction(() => document.getElementById("os-shortcut-status")?.textContent.startsWith("Temporary Project is no longer available"));
        assert.equal(await page.$('[aria-label="Close Temporary Project"]'), null);
        if (out) await page.screenshot({ path: path.join(out, "agent-os-stale-shortcut.png"), captureBeyondViewport: false });
        if (await page.$("#os-pin-manager:not([open]) summary")) await page.click("#os-pin-manager summary");
        await page.click('[aria-label="Remove shortcut for Temporary Project"]');
        assert.equal(await page.$('[aria-label="Open pinned Temporary Project"]'), null);
    } finally { await context.close(); }
    await checkLegacyWidgets(browser, base, token, out);
    await checkProjectWorkspace(browser, base, token, out, workspace);
    await checkLauncher(browser, base, store, token, out, workspace.limited);
}

async function checkScopedActivityShortcut(page, base, ids, limited) {
    await page.click(".os-project-activity summary");
    await page.click('[aria-label="Pin Logbook activity"]');
    const activityPin = '[aria-label="Open pinned Logbook activity"]';
    await page.waitForSelector(activityPin);
    await page.click(activityPin);
    await page.waitForSelector('.os-window.is-active [aria-label="Close Logbook activity"]');
    await page.waitForFunction(() => document.querySelector(".os-window.is-active .os-project-activity [role='status']")?.textContent.includes("queued"));
    assert.equal(await page.$eval(".os-window.is-active a", link => link.getAttribute("href")), `/projects/${ids[0]}?tab=events`);
    assert.equal((await fetch(`${base}/api/projects/${ids[1]}/desktop-summary`, { headers: { authorization: `Bearer ${limited}` } })).status, 403);
    assert.equal(await page.evaluate(id => Object.values(sessionStorage).join(" ").includes(id), ids[0]), false);
    await page.click(".os-window.is-active .os-pin-control");
    assert.equal(await page.$(activityPin), null);
    await page.click('[aria-label="Close Logbook activity"]');
    await page.click(".os-project-activity summary");
}

module.exports = { checkShortcuts, checkScopedActivityShortcut };
