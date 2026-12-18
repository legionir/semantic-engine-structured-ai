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
    const runtime = require("../../agent/agent");
    for (const [id, iterations] of [[a, 28], [b, 44]]) {
        const record = await read(id);
        const { dataRoot } = runtime.projects.createProjectContext(record);
        fs.mkdirSync(dataRoot, { recursive: true });
        fs.writeFileSync(path.join(dataRoot, "project.json"), JSON.stringify({ version: "1", settings: {
            MAX_ITERATIONS: iterations, AGENT_API_KEY: "private-visual-config-fixture"
        } }));
    }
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
            await target.locator(`#os-projects .os-project-row:has([aria-label="Pin project ${name}"]) .os-project-open`).click();
            return `[aria-label="${name} workspace"]`;
        };
        const calendar = await openProject(page, "Calendar");
        await page.click(`${calendar} .os-project-agents summary`);
        await page.waitForFunction(selector => document.querySelector(`${selector} .os-project-agents li`)?.textContent === "calendar-fixture", {}, calendar);
        await page.click(`${calendar} .os-project-activity summary`);
        await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .os-project-activity li`)].some(row => row.textContent.startsWith("Approval decision: Denied")), {}, calendar);
        await page.click(`${calendar} .os-project-activity summary`);
        await page.click(`${calendar} .os-project-settings summary`);
        await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .os-project-setting-values li`)].some(li => li.textContent === "Max iterations: 44 (Project)"), {}, calendar);
        await page.click(`${calendar} .os-project-settings summary`);
        const logbook = await openProject(page, "Logbook");
        assert.equal(await page.$$(".os-project-workspace").then(nodes => nodes.length), 2);
        assert.deepEqual(await page.$$eval(`${logbook} summary`, nodes => nodes.map(node => node.textContent)), ["Files preview", "Documentation", "Test results", "API reference", "Code index", "Database tables", "Project agents", "Tasks and tracked Console jobs", "Manifest Worker tasks", "Saved sessions", "Git", "Recent activity", "Project memory summary", "Settings"]);
        const beforeOpenA = apiRequests.length;
        await page.click(`${logbook} .os-project-agents summary`);
        await page.waitForFunction(selector => document.querySelector(`${selector} .os-project-agents li`)?.textContent === "logbook-fixture", {}, logbook);
        assert.equal(await page.$eval(`${calendar} .os-project-agents li`, node => node.textContent), "calendar-fixture");
        assert.deepEqual(apiRequests.slice(beforeOpenA), [`${base}/api/projects/${a}/agents`]);
        await page.click(`${logbook} .os-project-agents summary`);
        await page.click(`${logbook} .os-project-git summary`);
        assert.match(await page.$eval(`${logbook} .os-project-git p`, node => node.textContent), /logbook-fixture/);
        await page.click(`${logbook} .os-project-activity summary`);
        await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .os-project-activity li`)].some(row => row.textContent.startsWith("Approval decision: Approved")), {}, logbook);
        assert.doesNotMatch(await page.$eval(`${logbook} .os-project-activity`, node => node.textContent), /Denied|private-visual-approval-fixture/);
        if (out) {
            await page.click('[aria-label="Maximize Logbook"]');
            await page.waitForSelector('[aria-label="Restore Logbook"]');
            await page.$eval(`${logbook} .os-project-activity li`, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-project-decision.png"), captureBeyondViewport: false });
            await page.click('[aria-label="Restore Logbook"]');
        }
        await page.click(`${logbook} .os-project-activity summary`);
        await page.click(`${logbook} .os-project-settings summary`);
        await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .os-project-setting-values li`)].some(li => li.textContent === "Max iterations: 28 (Project)"), {}, logbook);
        assert.doesNotMatch(await page.$eval(`${logbook} .os-project-settings`, node => node.textContent), /private-visual-config-fixture|AGENT_API_KEY/);

        const href = (selector, target = logbook) => page.$eval(`${target} ${selector}`, link => link.getAttribute("href"));
        assert.equal(await href("header a:nth-of-type(1)"), `/console?project=${a}`);
        assert.equal(await href("header a:nth-of-type(2)"), `/projects/${a}?tab=overview`);
        assert.equal(await href(".os-project-git a"), `/console?project=${a}&open=project-changes`);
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
            await page.$eval(`${logbook} .os-project-settings`, node => node.scrollIntoView({ block: "center" }));
            await page.screenshot({ path: path.join(out, "agent-os-project-tuning.png"), captureBeyondViewport: false });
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
        await restricted.waitForFunction(selector => document.querySelector(`${selector} .os-project-settings [role=status]`)?.textContent.includes("admin console session"), {}, scopeSelector);
        assert.equal(await restricted.$$eval(`${scopeSelector} .os-project-setting-values li`, rows => rows.length), 0);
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
