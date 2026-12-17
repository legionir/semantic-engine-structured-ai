"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { scaleText } = require("./zoom-check");

async function checkFileList(browser, base, { token, limited, id, out }) {
    const root = path.resolve(process.env.PROJECTS_ROOT, "sample-0", "files");
    const wide = path.join(root, "many-fixture-files");
    const missing = path.join(root, "retry-fixture-folder");
    fs.mkdirSync(wide);
    fs.mkdirSync(missing);
    for (let i = 0; i < 143; i++) fs.writeFileSync(path.join(wide, `item-${String(i).padStart(3, "0")}.txt`), "A disposable text file.");
    const subject = new URL(`${base}/api/files`);
    subject.search = new URLSearchParams({ projectId: id, path: path.basename(wide) });
    const listed = await fetch(subject, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(listed.status, 200);
    const fixture = await listed.json();
    assert.equal(fixture.entries.length, 130);
    assert.equal(fixture.truncated, true);
    const beyondPage = fixture.entries.at(-1).name;
    const denied = await fetch(subject, { headers: { authorization: `Bearer ${limited}` } });
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /item-\d+\.txt/);

    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 900 });
        const listRequests = [];
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.origin === base && url.pathname === "/api/files") listRequests.push([url.searchParams.get("projectId"), url.searchParams.get("path")]);
        });
        const files = '[aria-label="Logbook workspace"] .os-project-files';
        const status = `${files} [role="status"]`;
        const list = `${files} li button`;
        const buttons = `${files} .os-file-pages`;
        const filter = `${files} input[type="search"]`;
        const waitState = expected => page.waitForFunction((selector, phrase) => document.querySelector(selector)?.textContent.includes(phrase), {}, status, expected);
        const clickNamed = async (selector, name) => {
            const match = await page.waitForFunction((query, label) => [...document.querySelectorAll(query)].find(button => !button.hidden && button.textContent === label), {}, selector, name);
            try { await match.asElement().click(); }
            finally { await match.dispose(); }
        };
        const clickEntry = name => clickNamed(list, name);
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await page.locator('#os-projects .os-project-row:has([aria-label="Pin project Logbook"]) .os-project-open').click();
        await page.click(`${files} summary`);
        await clickEntry(`${path.basename(wide)}/`);
        await waitState("Showing 1–120 of 130 matching items.");
        assert.match(await page.$eval(status, node => node.textContent), /Unlisted files were not searched/);
        assert.equal((await page.$$(list)).length, 120);
        const requestCount = listRequests.length;
        const next = `${buttons} button:nth-child(2)`;
        await page.focus(next);
        await page.keyboard.press("Enter");
        await waitState("Showing 121–130 of 130 matching items.");
        assert.equal((await page.$$(list)).length, 10);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), fixture.entries[120].name);
        assert.equal(await page.$eval(next, button => button.disabled), true);
        if (out) {
            await page.click('[aria-label="Maximize Logbook"]');
            await page.$eval(status, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-list-page.png"), captureBeyondViewport: false });
        }
        await page.click(`${buttons} button:first-child`);
        await waitState("Showing 1–120 of 130 matching items.");
        await page.type(filter, beyondPage);
        await waitState("Showing 1 of 1 matching item.");
        assert.deepEqual(await page.$$eval(list, elements => elements.map(element => element.textContent)), [beyondPage]);
        assert.equal(listRequests.length, requestCount, "local filters and pages make no new request");
        await clickEntry(beyondPage);
        await page.waitForFunction(selector => document.querySelector(`${selector} pre`)?.textContent === "A disposable text file.", {}, files);

        // A folder is fetched again on reopen, using the same scope and path.
        await page.click(`${files} summary`);
        await page.waitForFunction(selector => !document.querySelector(`${selector} li`), {}, files);
        fs.unlinkSync(path.join(wide, beyondPage));
        await page.click(`${files} summary`);
        await waitState("No matching items in this listing.");
        assert.deepEqual(listRequests.at(-1), [id, path.basename(wide)]);
        assert.equal(await page.$eval(`${files} .os-file-content`, node => node.hidden), true);
        await page.$eval(filter, input => { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); });
        await clickNamed(`${files} > button`, "Parent folder");
        await waitState("Project root.");
        fs.rmdirSync(missing);
        await clickEntry(`${path.basename(missing)}/`);
        await waitState("Files are unavailable here.");
        assert.equal((await page.$$(list)).length, 0);
        fs.mkdirSync(missing);
        fs.writeFileSync(path.join(missing, "after-retry.txt"), "Retry fixture");
        await clickNamed(`${files} > button`, "Retry folder");
        await waitState("Showing 1 of 1 matching item.");
        assert.deepEqual(listRequests.slice(-2), Array(2).fill([id, path.basename(missing)]));
        assert.equal(await page.$eval(filter, input => document.activeElement === input), true);
        assert.deepEqual(await page.$$eval(list, elements => elements.map(element => element.textContent)), ["after-retry.txt"]);
        await clickNamed(`${files} > button`, "Parent folder");
        await waitState("Project root.");
        await clickEntry(`${path.basename(wide)}/`);
        await waitState("Showing 1–120 of 130 matching items.");
        await page.setViewport({ width: 360, height: 900 });
        await page.click(next);
        await waitState("Showing 121–130 of 130 matching items.");
        await page.evaluate(scaleText, 2);
        assert.equal(await page.$eval(buttons, row => [...row.children].every(button => {
            const actual = button.getBoundingClientRect();
            const available = row.getBoundingClientRect();
            return actual.left >= available.left - 1 && actual.right <= available.right + 1 && actual.width >= 44 && actual.height >= 44;
        })), true, "paging controls fit a narrow workspace at 200% text");
        if (out) {
            await page.$eval(`${files} summary`, node => node.scrollIntoView({ block: "start", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-list-phone.png"), captureBeyondViewport: false });
        }
        assert.ok(listRequests.every(([projectId]) => projectId === id));
    } finally { await context.close(); }
    console.log("Project file list: bounded local pages, explicit listing limits, filtered deep match, exact-folder reopen and retry passed.");
}

module.exports = { checkFileList };
