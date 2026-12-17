"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const center = ".os-notice-center";
const projects = `${center} [aria-label="Notification project"]`;
const group = ".os-notice-settings input";
const theme = ".os-notice-settings select";
const notices = ".os-project-notices li";
const load = `${center} > button`;
const notificationWindow = "#os-apps button:nth-child(4)";

async function checkScopedNotifications(page, base, ids, out) {
    await page.click(notificationWindow);
    await page.waitForSelector(`${projects}:not([disabled])`);
    assert.deepEqual(await page.$$eval(`${projects} option`, nodes => nodes.map(node => node.textContent)), ["Choose project", "Logbook"]);
    await page.select(projects, ids[0]);
    await page.click(load);
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes("Approval decision: Approved"), {}, notices);
    assert.doesNotMatch(await page.$eval(notices, node => node.textContent), /Denied|private-visual-approval-fixture/);
    const at = 1797525792000;
    const writes = [];
    let reads = 0;
    const populate = request => {
        if (!["GET", "HEAD"].includes(request.method())) writes.push(request.method());
        if (request.url() !== `${base}/api/projects/${ids[0]}/desktop-summary`) return request.continue();
        reads++;
        const newest = { type: "run:end", at, project_id: ids[0], ordinal: 0, actor: null, source: "console-project" };
        const earlier = { ...newest, at: at - 10_000, ordinal: 1 };
        const named = { ...newest, type: "approval:request", at: at - 20_000, ordinal: 2, actor: "fixture-agent" };
        const approved = { ...newest, type: "approval:resolved", at: at - 25_000, ordinal: 4, decision: "approved" };
        const denied = { ...approved, at: at - 30_000, ordinal: 5, decision: "denied" };
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ schemaVersion: 1, project_id: ids[0], events: [
            earlier, newest, newest, named, approved, denied, { ...named, ordinal: 3, project_id: ids[1], actor: "forbidden-other-project" }
        ] }) });
    };
    await page.setRequestInterception(true);
    page.on("request", populate);
    try {
        await page.click(load);
        await page.waitForSelector(`${notices} time`);
        assert.equal(await page.$$eval(notices, rows => rows.length), 4);
        assert.match(await page.$eval(notices, row => row.textContent), /Run finished \(2 notices\).*Actor: Not recorded.*Console project activity/);
        const rendered = await page.$$eval(notices, rows => rows.map(row => row.textContent));
        assert.match(rendered[1], /Approval requested.*Actor: fixture-agent/);
        assert.match(rendered[2], /Approval decision: Approved/);
        assert.match(rendered[3], /Approval decision: Denied/);
        assert.equal(await page.$eval(`${notices} time`, node => node.dateTime), new Date(at).toISOString());
        assert.deepEqual(await page.$$eval(`${notices} a`, links => links.map(link => link.getAttribute("href"))), [
            ...Array(4).fill(`/console?project=${ids[0]}`)
        ]);
        await page.click(".os-notice-settings summary");
        await page.focus(group);
        await page.keyboard.press("Space");
        assert.equal(await page.$$eval(notices, rows => rows.length), 5, "show individual valid events, not duplicate or out-of-scope records");
        const previous = await page.$eval(theme, node => node.value);
        const choice = previous === "dark" ? "light" : "dark";
        await page.select(theme, choice);
        assert.equal(await page.$eval("html", node => node.dataset.themeChoice), choice);
        assert.match(await page.$eval("#os-theme", node => node.getAttribute("aria-label")), new RegExp(choice));
        await page.select(theme, previous);
        assert.deepEqual(writes, []);
        assert.equal(reads, 1, "display settings never reload records or call a backend mutation");
        await page.click('[aria-label="Close Notifications"]');
        await page.click(notificationWindow);
        await page.click(".os-notice-settings summary");
        assert.equal(await page.$eval(group, node => node.checked), false, "grouping preference lasts for the tab");
        await page.click(group);
        await page.waitForSelector(`${projects}:not([disabled])`);
        await page.select(projects, ids[0]);
        await page.click(load);
        await page.waitForSelector(`${notices} time`);
        assert.equal(await page.$$eval(notices, rows => rows.length), 4);
        if (out) {
            await page.click('[aria-label="Maximize Notifications"]');
            await page.screenshot({ path: path.join(out, "agent-os-notification-center.png"), captureBeyondViewport: false });
            await page.click(".os-notice-settings summary");
        }
    } finally {
        await page.setRequestInterception(false);
        page.off("request", populate);
    }
    await page.click(".os-notice-health summary");
    await page.waitForSelector(".os-notice-health time");
    assert.match(await page.$eval(".os-notice-health [role='status']", node => node.textContent), /Visible projects: 1 .*Actor: Console health check.*Source: System/);
    await page.click(".os-notice-health button:last-child");
    await page.waitForSelector('.os-window.is-active [aria-label="Close System"]');
    await page.click('[aria-label="Close System"]');
    await page.click(".os-package-history summary");
    await page.waitForFunction(() => document.querySelector(".os-package-history [role='status']")?.textContent.includes("requires an admin session"));
    assert.equal(await page.$(".os-package-history li"), null);
    await page.click(".os-notice-center .os-validation > summary");
    await page.waitForFunction(() => document.querySelector(".os-notice-center .os-validation [role='status']")?.textContent.includes("require an admin console session"));
    assert.equal(await page.$(".os-notice-center .os-validation li"), null);
    await page.click('[aria-label="Close Notifications"]');
}

async function checkWorkerNotices(page, out) {
    const panel = `${center} .os-validation`;
    await page.click(".os-package-history summary");
    await page.click(`${panel} > summary`);
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .os-worker-notice-meta`)].some(node => node.textContent.includes("Actor: Worker")), {}, panel);
    assert.equal(await page.$$eval(`${panel} li`, rows => rows.length), 2);
    const worker = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} li summary`)].find(node => node.textContent.startsWith("Completed: fixture.validation-complete")), {}, panel);
    await worker.asElement().click();
    assert.match(await page.$eval(`${panel} li details[open]`, node => node.textContent), /Validation checkpoint recorded/);
    assert.match(await page.$eval(`${panel} li`, node => node.parentElement.textContent), /Updated .*Actor: Worker .*Local validation queue/);
    assert.match(await page.$eval(`${panel} li`, node => node.parentElement.textContent), /Actor: Local operator.*Local validation queue/);
    if (out) {
        await page.$eval(`${panel} > summary`, node => node.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: path.join(out, "agent-os-worker-notices.png"), captureBeyondViewport: false });
    }
}

module.exports = { checkScopedNotifications, checkWorkerNotices };
