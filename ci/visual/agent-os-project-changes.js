"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { findBrowser, launch, loadModule } = require("./harness");

const { recordedFixture, repositoryState, token, limited, a, b, plain, nested, sameRun, secondRun } = require("../../test/agent-os/fixtures/recorded-git");
const link = project => `/console?${new URLSearchParams({ project, open: "project-changes" })}`;
const modal = ".project-changes-preview";

function requests(page) {
    const seen = [];
    page.on("request", request => {
        const url = new URL(request.url());
        if (/^\/api\/(snapshots|review)(\/|$)/.test(url.pathname)) seen.push([request.method(), url.pathname, url.searchParams.get("projectId"), url.searchParams.get("recordedOnly")]);
    });
    return seen;
}

async function assertReadOnly(page, expectedProject, expected) {
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.innerText.includes(text), {}, modal, expected);
    assert.equal(await page.$eval(`${modal} .changes-view > p code`, element => element.textContent), expectedProject);
    assert.equal(await page.$(`${modal} .changes-bulk, ${modal} .change-actions, ${modal} .changes-git-init`), null);
    assert.doesNotMatch(await page.$eval(modal, el => el.innerText), /Unrecorded live|run-not-yet-recorded/);
    assert.equal(new URL(page.url()).searchParams.has("open"), false);
}

async function checkBrowser(browser, base, out) {
    const admin = await browser.createBrowserContext(), restricted = await browser.createBrowserContext();
    try {
        const desktop = await admin.newPage();
        await desktop.setDefaultTimeout(8000);
        await desktop.setViewport({ width: 1280, height: 850 });
        await desktop.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const { origin } = new URL(desktop.url());
        const allDesktop = requests(desktop);
        await desktop.evaluate(id => localStorage.setItem("structured-ai.currentProjectId", id), b);
        await desktop.locator('#os-projects .os-project-row:has([aria-label="Pin project Logbook"]) .os-project-open').click();
        const gitSection = '[aria-label="Logbook workspace"] .os-project-git';
        await desktop.click(`${gitSection} summary`);
        assert.deepEqual(allDesktop, [], "There is no snapshot request until the link is followed.");
        assert.equal(await desktop.$eval(`${gitSection} a`, el => el.getAttribute("href")), link(a));
        assert.equal(await desktop.$eval(`${gitSection} a`, el => el.rel), "noopener");
        if (out) await desktop.screenshot({ path: path.join(out, "agent-os-git-desktop-handoff.png"), captureBeyondViewport: false });
        const target = browser.waitForTarget(item => item.browserContext() === admin && item.type() === "page" && item.url().startsWith(`${origin}/console?project=${a}`));
        await desktop.locator(`${gitSection} a`).click();
        const view = await (await target).page();
        view.setDefaultTimeout(8000);
        await view.setViewport({ width: 1280, height: 850 });
        await view.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        const seen = requests(view);
        await view.locator(`${modal} button[title="${sameRun}"]`).click();
        await assertReadOnly(view, a, "Recorded Logbook change");
        assert.doesNotMatch(await view.$eval(modal, el => el.innerText), /Calendar|\/tmp\//);
        assert.deepEqual(seen.at(-1), ["GET", `/api/snapshots/${sameRun}`, a, "1"]);
        assert.ok(await desktop.$(`${gitSection} a`), "Console opens separately from the Desktop window.");
        if (out) await view.screenshot({ path: path.join(out, "agent-os-git-task-changes-wide.png"), captureBeyondViewport: false });
        await view.locator(`${modal} button[title="${secondRun}"]`).click();
        await assertReadOnly(view, a, "Second recorded Logbook change");
        assert.deepEqual(seen.at(-1), ["GET", `/api/snapshots/${secondRun}`, a, "1"]);
        assert.ok(seen.every(([method, , id, mode]) => method === "GET" && id === a && mode === "1"));
        await view.close();

        const phone = await admin.newPage();
        phone.setDefaultTimeout(8000);
        await phone.setViewport({ width: 360, height: 740 });
        await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        const phoneRequests = requests(phone);
        await phone.goto(base + link(b), { waitUntil: "load" });
        await assertReadOnly(phone, b, "Recorded Calendar change");
        assert.doesNotMatch(await phone.$eval(modal, el => el.innerText), /Logbook/);
        assert.deepEqual(phoneRequests, [["GET", "/api/snapshots", b, "1"], ["GET", `/api/snapshots/${sameRun}`, b, "1"]]);
        const sizing = await phone.$eval(modal, el => [el.scrollWidth, el.clientWidth, el.getBoundingClientRect().width]);
        assert.ok(sizing[0] <= sizing[1] + 1 && sizing[2] <= 360);
        if (out) await phone.screenshot({ path: path.join(out, "agent-os-git-task-changes-phone.png"), captureBeyondViewport: false });

        await phone.goto(base + link(plain), { waitUntil: "load" });
        await assertReadOnly(phone, plain, "Not a Git repository");
        await phone.goto(base + link(nested), { waitUntil: "load" });
        await assertReadOnly(phone, nested, "only from a project at the repository root");
        await phone.goto(base + link("missing-project"), { waitUntil: "load" });
        await assertReadOnly(phone, "missing-project", "Task changes are unavailable for this project.");
        assert.deepEqual(phoneRequests.at(-1), ["GET", "/api/snapshots", "missing-project", "1"]);
        const count = phoneRequests.length;
        for (const invalid of ["/console?open=project-changes", `/console?project=${a}&project=${b}&open=project-changes`]) {
            await phone.goto(base + invalid, { waitUntil: "load" });
            await phone.waitForFunction(() => document.body.innerText.includes("without one valid project"));
            assert.equal(await phone.$(modal), null);
        }
        assert.equal(phoneRequests.length, count);

        await phone.setViewport({ width: 1280, height: 850 });
        await phone.goto(`${base}/console?project=${b}`, { waitUntil: "load" });
        await phone.waitForFunction(() => {
            const button = document.getElementById("taskChangesButton");
            return button && !button.disabled && button.getClientRects().length > 0;
        });
        await phone.locator("#taskChangesButton").click();
        try { await phone.waitForSelector(".changes-modal:not(.project-changes-preview) .change-actions"); }
        catch (error) {
            console.error("Normal Changes debug", phoneRequests, await phone.$$eval(".changes-modal", modals => modals.map(node => node.innerText)));
            throw error;
        }
        assert.ok(phoneRequests.some(([method, name, id, mode]) => method === "GET" && name === "/api/snapshots" && id === b && !mode),
            "The normal Console Changes tool still uses its existing interactive view.");

        const denied = await restricted.newPage();
        denied.setDefaultTimeout(8000);
        const deniedRequests = requests(denied);
        await denied.goto(`${base}${link(a)}&token=${limited}`, { waitUntil: "load" });
        await assertReadOnly(denied, a, "An admin Console session is required");
        assert.deepEqual(deniedRequests, [["GET", "/api/snapshots", a, "1"]]);
        assert.doesNotMatch(await denied.$eval(modal, el => el.innerText), /Recorded Logbook|shared\.txt|run-both/);
    } finally { await admin.close(); await restricted.close(); }
}

async function checkRefreshed(browser, base, root, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setDefaultTimeout(8000);
        await page.setViewport({ width: 1280, height: 850 });
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        await page.goto(`${base}${link(a)}&token=${token}`, { waitUntil: "load" });
        const row = `${modal} button[title="${sameRun}"]`;
        await page.locator(row).click();
        await assertReadOnly(page, a, "Recorded Logbook change");
        const replacement = "Re-recorded Logbook fixture";
        fs.writeFileSync(path.join(root, "shared.txt"), `${replacement}\n`);
        const { capture } = require("../../agent/runtime/RunSnapshots");
        const published = await capture(root, sameRun, "after");
        const onDisk = repositoryState(root);
        const match = result => new URL(result.url()).pathname === `/api/snapshots/${sameRun}`;
        const stale = page.waitForResponse(match);
        await page.locator(row).click();
        const refusal = await stale;
        assert.equal(refusal.status(), 409);
        const oldPair = new URL(refusal.url()).searchParams;
        assert.notEqual(oldPair.get("expected_after"), published.commit);
        assert.match(oldPair.get("expected_before"), /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
        await assertReadOnly(page, a, "The listed snapshot changed or is unavailable");
        assert.doesNotMatch(await page.$eval(modal, el => el.innerText), /Re-recorded Logbook fixture|Recorded Logbook change/);
        const refresh = await page.waitForFunction(sel => [...document.querySelectorAll(`${sel} button`)].find(button => button.textContent === "Refresh recorded tasks"), {}, modal);
        if (out) {
            await page.screenshot({ path: path.join(out, "agent-os-git-stale-record.png"), captureBeyondViewport: false });
        }
        const listedAgain = page.waitForResponse(response => new URL(response.url()).pathname === "/api/snapshots");
        try {
            await refresh.asElement().focus();
            await page.keyboard.press("Enter");
        } finally { await refresh.dispose(); }
        assert.equal((await listedAgain).status(), 200);
        await page.waitForSelector(row);
        await assertReadOnly(page, a, "Recorded tasks refreshed. Choose a task");
        assert.equal(await page.$eval(modal, el => el.querySelector('[role="tab"]') === document.activeElement), true);
        assert.doesNotMatch(await page.$eval(modal, el => el.innerText), /Re-recorded Logbook fixture/);
        const selected = page.waitForResponse(match);
        await page.locator(row).click();
        const fresh = await selected;
        assert.equal(fresh.status(), 200);
        assert.equal(new URL(fresh.url()).searchParams.get("expected_after"), published.commit);
        await assertReadOnly(page, a, replacement);
        assert.deepEqual(repositoryState(root), onDisk);
    } finally { await context.close(); }
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]), executable = findBrowser();
    assert.ok(puppeteer && executable, "Puppeteer and Chrome are required for the exact-project Git handoff fixture.");
    const { app, first, other, noGit, close } = await recordedFixture();
    let browser;
    try {
        const before = [repositoryState(first), repositoryState(other)];
        browser = await launch(puppeteer, executable);
        await checkBrowser(browser, app.base, out);
        assert.deepEqual([repositoryState(first), repositoryState(other)], before, "The handoff did not change working files, objects or refs.");
        assert.equal(fs.existsSync(path.join(first, ".git", "structured-ai", "reviews")), false);
        assert.equal(fs.existsSync(path.join(noGit, ".git")), false);
        await checkRefreshed(browser, app.base, first, out);
        console.log("Chrome: stale recorded pair recovery, exact-project read-only Git handoff, same-run sibling separation, recorded-only reads, missing/nested/scoped fences, unchanged normal Changes and 360px layout passed.");
    } finally {
        if (browser) await browser.close();
        await close();
    }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
