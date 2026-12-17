"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function checkProjectWorkspace(browser, base, token, out, { limited, ids }) {
    const [a, b] = ids;
    const root = path.resolve(process.env.PROJECTS_ROOT, "sample-0", "files", ".git");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "HEAD"), "ref: refs/heads/logbook-fixture\n");
    const authorization = { authorization: `Bearer ${token}` };
    const read = async id => {
        const response = await fetch(`${base}/api/projects/${id}`, { headers: authorization });
        assert.equal(response.status, 200);
        return (await response.json()).project;
    };
    const originalB = await read(b);
    const context = await browser.createBrowserContext();
    const scoped = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 920 });
        const apiRequests = [];
        page.on("request", request => {
            if (new URL(request.url()).pathname.startsWith("/api/projects/")) apiRequests.push(request.url());
        });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const openProject = async (target, name) => {
            const button = await target.waitForFunction(title => [...document.querySelectorAll("#os-projects .os-project-open")].find(node => node.textContent === title), {}, name);
            await button.asElement().click();
            return `[aria-label="${name} workspace"]`;
        };
        const calendar = await openProject(page, "Calendar");
        await page.click(`${calendar} .os-project-agents summary`);
        await page.waitForFunction(selector => document.querySelector(`${selector} .os-project-agents li`)?.textContent === "calendar-fixture", {}, calendar);
        const logbook = await openProject(page, "Logbook");
        assert.equal(await page.$$(".os-project-workspace").then(nodes => nodes.length), 2);
        assert.deepEqual(await page.$$eval(`${logbook} summary`, nodes => nodes.map(node => node.textContent)), ["Files preview", "Project agents", "Tasks and tracked Console jobs", "Saved sessions", "Git", "Recent activity", "Project memory summary", "Settings"]);
        const beforeOpenA = apiRequests.length;
        await page.click(`${logbook} .os-project-agents summary`);
        await page.waitForFunction(selector => document.querySelector(`${selector} .os-project-agents li`)?.textContent === "logbook-fixture", {}, logbook);
        assert.equal(await page.$eval(`${calendar} .os-project-agents li`, node => node.textContent), "calendar-fixture");
        assert.deepEqual(apiRequests.slice(beforeOpenA), [`${base}/api/projects/${a}/agents`]);
        await page.click(`${logbook} .os-project-agents summary`);
        await page.click(`${logbook} .os-project-git summary`);
        assert.match(await page.$eval(`${logbook} .os-project-git p`, node => node.textContent), /logbook-fixture/);
        await page.click(`${logbook} .os-project-settings summary`);

        const href = (selector, target = logbook) => page.$eval(`${target} ${selector}`, link => link.getAttribute("href"));
        assert.equal(await href("header a:nth-of-type(1)"), `/console?project=${a}`);
        assert.equal(await href("header a:nth-of-type(2)"), `/projects/${a}?tab=overview`);
        assert.equal(await href(".os-project-git a"), `/console?project=${a}`);
        assert.equal(await href(".os-project-jobs a:nth-of-type(1)"), `/projects/${a}?tab=plan`);
        assert.equal(await href(".os-project-jobs a:nth-of-type(2)"), `/projects/${a}?tab=runs`);
        assert.equal(await href(".os-project-sessions a"), `/projects/${a}?tab=sessions`);
        assert.equal(await href(".os-project-activity a"), `/projects/${a}?tab=events`);
        assert.equal(await href(".os-project-memory a"), `/projects/${a}?tab=memory`);
        assert.equal(await href(".os-project-settings a", calendar), `/projects/${b}?tab=settings`);
        if (out) {
            await page.click('[aria-label="Maximize Logbook"]');
            await page.$eval(`${logbook} header`, node => node.scrollIntoView({ block: "start" }));
            await page.screenshot({ path: path.join(out, "agent-os-project-workspace.png"), captureBeyondViewport: false });
        }

        // Put the other project in Console's remembered state first. Use the
        // actual Desktop handoff, then save only an innocuous fixture name.
        const other = await context.newPage();
        await other.goto(`${base}/projects/${b}?tab=settings`, { waitUntil: "load" });
        await other.waitForFunction(() => document.querySelector('#dashboardBody input[name="name"]')?.value === "Calendar");
        await other.close();
        const settingsLink = `${logbook} .os-project-settings a`;
        await Promise.all([page.waitForNavigation({ waitUntil: "load" }), page.click(settingsLink)]);
        const field = '#dashboardBody input[name="name"]';
        await page.waitForFunction(selector => document.querySelector(selector)?.value === "Logbook", {}, field);
        assert.equal(new URL(page.url()).pathname, `/projects/${a}`);
        assert.equal(new URL(page.url()).searchParams.get("tab"), "settings");
        const patch = page.waitForResponse(response => response.request().method() === "PATCH");
        await page.$eval(field, input => { input.value = "Logbook fixture renamed"; });
        await page.click('#dashboardBody button[type="submit"]');
        const result = await patch;
        assert.equal(result.url(), `${base}/api/projects/${a}`);
        assert.equal(result.status(), 200);
        assert.equal((await read(a)).name, "Logbook fixture renamed");
        assert.deepEqual(await read(b), originalB);

        const restricted = await scoped.newPage();
        await restricted.setViewport({ width: 360, height: 740 });
        await restricted.goto(`${base}/desktop.html?token=${limited}`, { waitUntil: "load" });
        const scopeSelector = await openProject(restricted, "Logbook fixture renamed");
        assert.deepEqual(await restricted.$$eval("#os-projects .os-project-open", nodes => nodes.map(node => node.textContent)), ["Logbook fixture renamed"]);
        await restricted.click(`${scopeSelector} .os-project-settings summary`);
        assert.equal(await restricted.$eval(`${scopeSelector} .os-project-settings a`, link => link.getAttribute("href")), `/projects/${a}?tab=settings`);
        const restrictedAuth = { authorization: `Bearer ${limited}`, "content-type": "application/json" };
        assert.equal((await fetch(`${base}/api/projects/${b}`, { headers: restrictedAuth })).status, 403);
        const refused = await fetch(`${base}/api/projects/${a}`, { method: "PATCH", headers: restrictedAuth,
            body: JSON.stringify({ name: "Read-only fixture must not save" }) });
        assert.equal(refused.status, 403);
        assert.equal((await read(a)).name, "Logbook fixture renamed");
        if (out) {
            await restricted.$eval(`${scopeSelector} .os-project-settings`, node => node.scrollIntoView({ block: "center" }));
            await restricted.screenshot({ path: path.join(out, "agent-os-project-workspace-phone.png"), captureBeyondViewport: false });
        }
    } finally {
        await context.close();
        await scoped.close();
        const original = await read(a);
        if (original.name === "Logbook fixture renamed") {
            const restore = await fetch(`${base}/api/projects/${a}`, { method: "PATCH", headers: { ...authorization, "content-type": "application/json" }, body: JSON.stringify({ name: "Logbook" }) });
            assert.equal(restore.status, 200);
        }
    }
}

module.exports = { checkProjectWorkspace };
