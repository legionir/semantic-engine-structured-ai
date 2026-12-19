"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { terminalFixture } = require("./agent-os-terminal");

const token = "developer-terminal-admin-fixture-only";
const limited = "developer-terminal-scoped-fixture-only";
const [a, b] = ["prj-developer-logbook", "prj-developer-calendar"];
const selected = ".project-terminal-handoff";
const params = (project, workflow) => new URLSearchParams({ project, open: "project-terminal", workflow });

async function main(out) {
    const chrome = findBrowser(), puppeteer = loadModule(["puppeteer-core"]);
    assert.ok(chrome && puppeteer, "Chrome and puppeteer-core are required for this fixture.");
    const store = fs.mkdtempSync(path.join(os.tmpdir(), "developer-terminal-ui-"));
    const fixture = terminalFixture();
    Object.assign(process.env, { PROJECTS_ROOT: path.join(store, "projects"), STRUCTURED_AI_ROOT: path.join(store, "system"),
        CONSOLE_TERMINAL_ENABLED: "true", CONSOLE_TERMINAL_MAX_SESSIONS: "4",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [a], permissions: ["project:read"] } }) });
    let app, browser;
    try {
        app = await bootApp(token, { terminal: fixture.options });
        const api = (route, actor = token, body) => fetch(`${app.base}${route}`, { method: body ? "POST" : "GET",
            headers: { authorization: `Bearer ${actor}`, ...(body ? { "content-type": "application/json" } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}) });
        for (const [id, name, folder] of [[a, "Logbook", "alpha"], [b, "Calendar", "beta"]]) {
            assert.equal((await api("/api/projects", token, { id, name, folder, createIfMissing: true, autoStart: false })).status, 201);
        }
        for (const projectId of [a, b]) {
            const response = await api("/api/terminal", token, { projectId, cols: 80, rows: 24 });
            assert.equal(response.status, 201);
        }
        const exact = await api(`/api/terminal?projectId=${a}`);
        assert.equal(exact.status, 200);
        const listing = await exact.json();
        assert.equal(listing.project_id, a);
        assert.equal(listing.capacityReached, false);
        assert.deepEqual(listing.sessions.map(session => session.project_id), [a]);
        assert.equal(listing.shell, undefined);
        assert.equal(listing.cwd, undefined);
        assert.equal(listing.sessions[0].cwd, undefined);
        assert.equal((await api(`/api/terminal?projectId=${a}`, limited)).status, 403);
        assert.equal((await api("/api/terminal?projectId=missing")).status, 404);
        assert.equal((await api(`/api/terminal?projectId=${a}&projectId=${b}`)).status, 400);
        assert.equal((await api("/api/terminal?projectId=")).status, 400);
        assert.equal((await (await api("/api/terminal")).json()).sessions.length, 2);
        assert.equal(fixture.starts.length, 2);
        browser = await launch(puppeteer, chrome);
        const owner = await browser.createBrowserContext();
        const desktop = await owner.newPage();
        await desktop.setViewport({ width: 1280, height: 850 });
        await desktop.goto(`${app.base}/desktop.html?token=${token}`, { waitUntil: "load" });
        await desktop.evaluate(id => localStorage.setItem("structured-ai.currentProjectId", id), b);
        await desktop.locator('#os-projects .os-project-row:has([aria-label="Pin project Logbook"]) .os-project-open').click();
        const workspace = '[aria-label="Logbook workspace"]';
        for (const [section, workflow] of [["tests", "tests"], ["symbols", "code-index"], ["database", "database"]]) {
            const area = `${workspace} .os-project-${section}`;
            await desktop.locator(`${area} summary`).click();
            const link = await desktop.$eval(`${area} a`, node => ({ href: node.getAttribute("href"), rel: node.rel, target: node.target }));
            assert.deepEqual(link, { href: `/console?${params(a, workflow)}`, rel: "noopener", target: "_blank" });
            if (section !== "tests") await desktop.locator(`${area} summary`).click();
        }
        if (out) {
            await desktop.$eval(`${workspace} .os-project-tests a`, link => link.scrollIntoView({ block: "center", behavior: "instant" }));
            await desktop.screenshot({ path: path.join(out, "agent-os-developer-terminal-link.png"), captureBeyondViewport: false });
        }
        const popup = browser.waitForTarget(target => target.browserContext() === owner && target.type() === "page" && target.url().startsWith(`${app.base}/console?project=${a}`));
        await desktop.locator(`${workspace} .os-project-tests a`).click();
        const review = await (await popup).page();
        await review.setViewport({ width: 1280, height: 850 });
        await review.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        await review.waitForSelector(`${selected} .terminal-new:not(:disabled)`, { visible: true });
        assert.match(await review.$eval(selected, el => el.innerText), /Tests: Project Terminal/);
        assert.match(await review.$eval(`${selected} .project-terminal-body > p`, el => el.innerText), new RegExp(a));
        assert.equal(await review.$$eval(`${selected} .terminal-tab-select`, list => list.length), 1);
        assert.equal(await review.$(`${selected} .xterm`), null);
        assert.equal(fixture.starts.length, 2, "opening the handoff neither starts nor attaches a shell");
        assert.ok((await (await api("/api/terminal")).json()).sessions.every(session => session.attached === 0));
        assert.equal(new URL(review.url()).searchParams.has("workflow"), false);
        if (out) await review.screenshot({ path: path.join(out, "agent-os-developer-terminal-wide.png"), captureBeyondViewport: false });
        const post = review.waitForResponse(r => new URL(r.url()).pathname === "/api/terminal" && r.request().method() === "POST");
        await review.locator(`${selected} .terminal-new`).click();
        const created = await post;
        assert.equal(created.status(), 201);
        assert.deepEqual(JSON.parse(created.request().postData()), { cols: 100, rows: 30, projectId: a });
        assert.equal(fixture.starts.length, 3);
        assert.equal(fixture.writes.length, 0, "no command was passed through any link or by Create");
        assert.equal(fixture.starts.at(-1), fixture.starts[0]);
        await review.waitForSelector(`${selected} .terminal-connection.connected`, { visible: true });
        fixture.adapters.at(-1).emit("Fixture terminal ready\r\n");
        await review.waitForFunction(selector => document.querySelector(`${selector} .xterm-rows`)?.innerText.includes("Fixture terminal ready"), {}, selected);
        assert.ok(await review.$eval(`${selected} .terminal-host`, el => el.getBoundingClientRect().height >= 220));
        if (out) await review.screenshot({ path: path.join(out, "agent-os-developer-terminal-active.png"), captureBeyondViewport: false });
        await review.close();

        const phone = await owner.newPage();
        await phone.setViewport({ width: 360, height: 740, isMobile: true, hasTouch: true });
        await phone.goto(`${app.base}/console?${params(a, "database")}`, { waitUntil: "load" });
        await phone.waitForSelector(`${selected} .terminal-new:not(:disabled)`, { visible: true });
        assert.match(await phone.$eval(selected, el => el.innerText), /Database: Project Terminal/);
        assert.equal(await phone.$(`${selected} .xterm`), null);
        assert.equal(await phone.$eval(selected, node => node.scrollWidth <= node.clientWidth), true);
        assert.equal(fixture.starts.length, 3);
        if (out) await phone.screenshot({ path: path.join(out, "agent-os-developer-terminal-phone.png"), captureBeyondViewport: false });
        await phone.close();

        const constrained = await browser.createBrowserContext();
        const refused = await constrained.newPage();
        await refused.goto(`${app.base}/desktop.html?token=${limited}`, { waitUntil: "load" });
        await refused.goto(`${app.base}/console?${params(a, "code-index")}`, { waitUntil: "load" });
        await refused.waitForSelector(`${selected} .terminal-error`, { visible: true });
        assert.equal(await refused.$eval(`${selected} .terminal-new`, button => button.disabled), true);
        await constrained.close();

        const bad = await owner.newPage();
        await bad.goto(`${app.base}/console?${params(a, "tests")}&command=fixture`, { waitUntil: "load" });
        await bad.waitForFunction(() => document.body.innerText.includes("Couldn’t open Terminal without one valid project and workflow."));
        assert.equal(await bad.$(selected), null);
        assert.equal(fixture.starts.length, 3);
        assert.deepEqual(fixture.writes, []);
        console.log("Developer Terminal: exact project, existing admin gate, passive wide/phone handoff, explicit fake shell, no command, no fallback.");
    } finally {
        await browser?.close();
        await app?.close();
        fs.rmSync(store, { recursive: true, force: true });
    }
}
main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
