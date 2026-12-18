"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { waitFor } = require("../../test/helpers/wait-for");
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

    const downloads = fs.mkdtempSync(path.join(path.dirname(root), "browser downloads "));
    let context;
    try {
        context = await browser.createBrowserContext({ downloadBehavior: { policy: "allow", downloadPath: downloads } });
        const page = await context.newPage();
        await page.evaluateOnNewDocument(() => {
            const revoke = URL.revokeObjectURL;
            window.revokedFileCopies = [];
            URL.revokeObjectURL = href => {
                window.revokedFileCopies.push(href);
                return revoke.call(URL, href);
            };
        });
        await page.setViewport({ width: 1280, height: 900 });
        const listRequests = [], searchRequests = [], fileRequests = [];
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.origin !== base) return;
            if (url.pathname === "/api/files") {
                const request = [url.searchParams.get("projectId"), url.searchParams.get("path")];
                listRequests.push(request);
                if (url.searchParams.has("name_query")) searchRequests.push([...request, url.searchParams.get("name_query")]);
            }
            if (url.pathname === "/api/files/download") fileRequests.push([...url.searchParams]);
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

        const loaded = new Set(fixture.entries.map(row => row.name));
        const notListed = fs.readdirSync(wide).find(name => !loaded.has(name));
        assert.ok(notListed);
        const setFilter = value => page.$eval(filter, (input, text) => {
            input.value = text;
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
        await setFilter(notListed);
        await waitState("No matching items in this listing.");
        assert.deepEqual(searchRequests, [], "typing never starts a server search");
        await clickNamed(`${files} > button`, "Search folder by name");
        await waitState("Filename search in this folder only.");
        assert.deepEqual(searchRequests, [[id, path.basename(wide), notListed]]);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), notListed);
        assert.deepEqual(await page.$$eval(list, nodes => nodes.map(node => node.textContent)), [notListed]);
        if (out) {
            await page.$eval(status, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-name-search.png"), captureBeyondViewport: false });
            await page.setViewport({ width: 360, height: 740 });
            await page.$eval(status, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            assert.equal(await page.$eval(files, node => node.scrollWidth <= node.clientWidth), true);
            await page.screenshot({ path: path.join(out, "agent-os-file-name-search-phone.png"), captureBeyondViewport: false });
            await page.setViewport({ width: 1280, height: 900 });
        }
        const selected = path.join(wide, notListed), staged = `${selected}.fixture-new`;
        fs.writeFileSync(staged, "Current result after search refresh", { flag: "wx" });
        fs.renameSync(staged, selected);
        await clickEntry(notListed);
        await page.waitForFunction(selector => document.querySelector(`${selector} .os-file-content`)?.textContent.includes("This preview is no longer current"), {}, files);
        await clickNamed(`${files} .os-file-download button`, "Refresh folder");
        await waitState("Filename search in this folder only.");
        assert.deepEqual(searchRequests, Array(2).fill([id, path.basename(wide), notListed]));
        await clickEntry(notListed);
        await page.waitForFunction(selector => document.querySelector(`${selector} pre`)?.textContent === "Current result after search refresh", {}, files);
        await setFilter(beyondPage);
        await waitState("Showing 1 of 1 matching item.");
        assert.equal(searchRequests.length, 2);

        // A folder is fetched again on reopen, using the same scope and path.
        await page.click(`${files} summary`);
        await page.waitForFunction(selector => !document.querySelector(`${selector} li`), {}, files);
        fs.unlinkSync(path.join(wide, beyondPage));
        await page.click(`${files} summary`);
        await waitState("No matching items in this listing.");
        assert.deepEqual(listRequests.at(-1), [id, path.basename(wide)]);
        assert.equal(await page.$eval(`${files} .os-file-content`, node => node.hidden), true);
        await page.$eval(filter, input => { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); });
        const name = "original café & copy.bin";
        const original = Buffer.from([0, 255, 128, 239, 187, 191, 97, 13, 10]);
        fs.writeFileSync(path.join(root, name), original);
        fs.writeFileSync(path.join(root, "grown fixture.bin"), "small before listing");
        fs.writeFileSync(path.join(root, "oversize fixture.bin"), Buffer.alloc(4 * 1024 * 1024 + 1));
        await clickNamed(`${files} > button`, "Parent folder");
        await waitState("Project root.");
        assert.equal(fileRequests.length, 0, "listing and text preview do not prepare a download");
        await checkDownload(page, { base, id, limited, name, original, downloads, root, files, out, fileRequests, clickEntry });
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
    } finally {
        try { await context?.close(); } finally { fs.rmSync(downloads, { recursive: true, force: true }); }
    }
    console.log("Project file list: bounded local pages, explicit listing limits, filtered deep match and explicit name search beyond loaded rows, exact-folder reopen, retry and bounded scoped downloads passed.");
}


async function checkDownload(page, { base, id, limited, name, original, downloads, root, files, out, fileRequests, clickEntry }) {
    const prepare = `${files} .os-file-download button`;
    const status = `${files} .os-download-note`;
    const link = `${files} a[download]:not([hidden])`;
    const waitStatus = text => page.waitForFunction((selector, phrase) => document.querySelector(selector)?.textContent.includes(phrase), {}, status, text);
    const query = new URLSearchParams({ projectId: id, path: name });
    const denied = await fetch(`${base}/api/files/download?${query}`, { headers: { authorization: `Bearer ${limited}` } });
    assert.equal(denied.status, 403);
    assert.notDeepEqual(Buffer.from(await denied.arrayBuffer()), original);
    await clickEntry(name);
    assert.equal(fileRequests.length, 0, "selecting an unsupported preview type does not read its bytes");
    await page.focus(prepare);
    await page.keyboard.press("Enter");
    await waitStatus("File copy ready");
    const url = await page.$eval(link, anchor => ({ href: anchor.href, label: anchor.download, focused: anchor === document.activeElement }));
    assert.match(url.href, /^blob:/);
    assert.equal(url.label, name);
    assert.equal(url.focused, true);
    assert.equal(fileRequests.length, 1);
    assert.deepEqual(fileRequests[0].slice(0, 2), [...query], "an exact project and path with no URL credential");
    assert.equal(fileRequests[0][2][0], "expected_revision");
    assert.match(fileRequests[0][2][1], /^[a-f0-9]{64}$/);
    if (out) {
        await page.$eval(link, node => node.closest(".os-file-content").scrollIntoView({ block: "center", behavior: "instant" }));
        await page.screenshot({ path: path.join(out, "agent-os-file-download.png"), captureBeyondViewport: false });
        await page.setViewport({ width: 360, height: 900 });
        await page.evaluate(scaleText, 2);
        await page.$eval(link, node => node.closest(".os-file-content").scrollIntoView({ block: "start", behavior: "instant" }));
        assert.equal(await page.$eval(link, node => {
            const rect = node.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth && rect.height >= 44;
        }), true);
        await page.screenshot({ path: path.join(out, "agent-os-file-download-phone.png"), captureBeyondViewport: false });
        await page.evaluate(scaleText, 1);
        await page.setViewport({ width: 1280, height: 900 });
    }
    // The optional phone screenshot changes the viewport and can reset focus.
    // The prepare action moved focus to this link before that, as checked above.
    await page.focus(link);
    assert.equal(await page.$eval(link, anchor => anchor === document.activeElement), true);
    await page.keyboard.press("Enter");
    // Chrome can replace a non-ASCII blob filename with "download". The
    // proposed Unicode filename and the exact saved bytes are separate checks.
    const allowedNames = new Set([name, "download"]);
    let downloaded;
    await waitFor(() => {
        const found = fs.readdirSync(downloads);
        if (found.length !== 1 || !allowedNames.has(found[0])) return false;
        downloaded = path.join(downloads, found[0]);
        return fs.statSync(downloaded).size === original.length;
    }, { label: "the original browser download" });
    assert.deepEqual(fs.readFileSync(downloaded), original);
    await clickEntry("oversize fixture.bin");
    await waitStatus("4 MiB per file");
    assert.equal(await page.$(prepare), null);
    assert.equal(await page.$(link), null);
    assert.equal(fileRequests.length, 1, "oversized files do not transfer bytes");
    assert.deepEqual(await page.evaluate(() => window.revokedFileCopies), [url.href], "changing selection revokes the previous copy");
    fs.truncateSync(path.join(root, "grown fixture.bin"), 4 * 1024 * 1024 + 1);
    await clickEntry("grown fixture.bin");
    await page.click(prepare);
    await waitStatus("Download unavailable");
    assert.equal(await page.$(link), null);
    assert.equal(await page.$eval(prepare, button => button.hidden && !button.hasAttribute("aria-disabled")), true);
    assert.deepEqual(fileRequests[1].slice(0, 2), [["projectId", id], ["path", "grown fixture.bin"]]);
    assert.equal(fileRequests[1][2][0], "expected_revision");
    assert.match(fileRequests[1][2][1], /^[a-f0-9]{64}$/);
}

module.exports = { checkFileList };
