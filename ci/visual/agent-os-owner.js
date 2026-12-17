"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const catalog = require("../../agent/os/Catalog");
const { checkProjectPinRestart } = require("./agent-os-project-pin");
const example = require("../../docs/agent-os/example-card.json");
const token = "agent-os-owner-browser-fixture";
const password = "owner-desktop-browser-fixture-password";
const privateProject = "prj-owner-fixture";
const card = { ...example, id: "sample.owner-card", name: "Owner fixture card" };
const meta = { actor: "fixture", correlationId: "browser-owner-layout" };

async function login(page, base, viewport = { width: 1280, height: 850, deviceScaleFactor: 1 }) {
    await page.setViewport(viewport);
    await page.goto(`${base}/desktop.html`, { waitUntil: "load" });
    await page.waitForSelector("#consolePassword");
    assert.equal(await page.$("#os-owner-desktop:not([hidden])"), null);
    await page.type("#consolePassword", password);
    await page.click("#consoleLoginButton");
    await page.waitForSelector("#os-owner-desktop:not([hidden])");
    await page.click("#os-owner-desktop summary");
}

async function ownerAccessibility(browser, base, out) {
    const { scaleText, layoutFindings } = require("./zoom-check");
    const { source: axeSource } = require("axe-core");
    const evidence = [];
    for (const theme of ["light", "dark"]) {
        const context = await browser.createBrowserContext();
        try {
            const page = await context.newPage();
            await page.evaluateOnNewDocument(value => localStorage.setItem("structured-ai-theme", value), theme);
            await login(page, base, { width: 360, height: 800, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
            assert.equal(await page.$eval("html", node => node.dataset.theme), theme);
            await page.waitForSelector("#os-owner-desktop[open] #os-save-owner-layout");
            await page.waitForSelector('[aria-label="Close Owner fixture project"]');
            await page.$eval("#os-owner-desktop summary", node => node.scrollIntoView({ block: "start" }));
            await page.evaluate(axeSource);
            const axe = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations
                .map(item => ({ id: item.id, impact: item.impact, targets: item.nodes.map(node => node.target.join(" ")) })));
            await page.evaluate(scaleText, 2);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const zoom = await page.evaluate(layoutFindings);
            evidence.push({ theme, axe, zoom });
            if (out && theme === "light") {
                await page.$eval(".os-window.is-active", node => node.scrollIntoView({ block: "start" }));
                await page.screenshot({ path: path.join(out, "agent-os-owner-zoom.png"), captureBeyondViewport: false });
            }
        } finally { await context.close(); }
    }
    for (const result of evidence) console.log(JSON.stringify(result));
    if (out) fs.writeFileSync(path.join(out, "owner-controls-a11y.json"), JSON.stringify({ scope: "owner-only controls with layout restored, 360 px", evidence }, null, 2));
    for (const { axe, zoom } of evidence) {
        assert.equal(axe.filter(item => ["serious", "critical"].includes(item.impact)).length, 0);
        assert.equal((zoom.hOverflow ? 1 : 0) + zoom.offRight.length + zoom.clipped.length, 0);
    }
}

async function main([out]) {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-owner-browser-"));
    const puppeteer = loadModule(["puppeteer-core"]);
    const executable = findBrowser();
    assert.ok(puppeteer && executable);
    process.env.AGENT_CONSOLE_PASSWORD_REQUIRED = "true";
    process.env.AGENT_CONSOLE_PASSWORD = password;
    process.env.AGENT_OS_ENABLE_OWNER_DESKTOP = "1";
    process.env.AGENT_OS_ENABLE_NOTES = "1";
    process.env.AGENT_OS_DECLARATIVE_CATALOG = store;
    catalog.register(store, card, meta);
    let app, browser;
    try {
        app = await bootApp(token, { seedDataHome(home) { process.env.PROJECTS_ROOT = path.join(home, "fixture-projects"); } });
        const registered = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ id: privateProject, name: "Owner fixture project", folder: "owner-fixture", createIfMissing: true, autoStart: false }) });
        assert.equal(registered.status, 201, await registered.text());
        browser = await launch(puppeteer, executable);
        const initialContext = await browser.createBrowserContext();
        let dimensions;
        try {
            const page = await initialContext.newPage();
            await login(page, app.base);
            await page.waitForSelector("#os-projects .os-project-open");
            await page.click("#os-projects .os-project-open");
            await page.click(".os-window.is-active .os-pin-control");
            await page.focus(".os-window.is-active .os-title");
            await page.keyboard.press("ArrowRight");
            dimensions = await page.$eval(".os-window.is-active", row => ["x", "y", "w", "h"].map(key => row.style.getPropertyValue(`--os-${key}`)));
            await page.click("#os-space-tools summary");
            await page.click("#os-add-space");
            await page.select("#os-space", "space-1");
            await page.select("#os-move", "space-2");
            await page.select("#os-space", "space-2");
            await page.click("#os-cards button");
            await page.waitForSelector('[aria-label="Close Owner fixture card"]');
            await page.click(".os-window.is-active .os-pin-control");
            await page.click("#os-apps button:first-child");
            await page.focus('.os-window:has([aria-label="Close Owner fixture project"]) .os-title');
            await page.click("#os-apps button:last-child");
            const draft = ".os-notes textarea:not([disabled])";
            await page.waitForSelector(draft);
            await page.type(draft, "unsaved fixture note");
            await page.click("#os-save-owner-layout");
            await page.waitForFunction(() => document.querySelector("#os-owner-layout-status").textContent === "Saved the current layout.");
            await page.click("#os-restore-owner-layout");
            await page.waitForFunction(() => document.querySelector("#os-owner-layout-status").textContent.startsWith("Close Notes"));
            assert.equal(await page.$eval(draft, node => node.value), "unsaved fixture note");
            assert.equal(await page.evaluate(() => Object.values(sessionStorage).join(" ").includes("prj-owner-fixture")), false);
            await page.click('[aria-label="Close Notes"]');
            await page.click(".os-note-decision:not([hidden]) button:last-of-type");
        } finally { await initialContext.close(); }
        catalog.remove(store, card, meta);
        const newContext = await browser.createBrowserContext();
        try {
            const page = await newContext.newPage();
            await login(page, app.base);
            assert.equal(await page.$('[aria-label="Close Owner fixture project"]'), null, "no automatic import into a fresh browser");
            await page.click("#os-restore-owner-layout");
            await page.waitForFunction(() => document.querySelector("#os-owner-layout-status").textContent.includes("1 unavailable window was skipped"));
            assert.equal(await page.$eval("#os-space", node => node.value), "space-2");
            await page.waitForSelector('[aria-label="Close Owner fixture project"]');
            assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 2);
            assert.equal(await page.$eval(".os-window.is-active h2", row => row.textContent), "Owner fixture project");
            assert.deepEqual(await page.$eval(".os-window.is-active", row => ["x", "y", "w", "h"].map(key => row.style.getPropertyValue(`--os-${key}`))), dimensions);
            const pins = await page.$$eval("#os-pins button", rows => rows.map(node => node.textContent));
            assert.deepEqual(pins, ["Owner fixture project", "Unavailable card (sample.owner-card)"]);
            assert.equal(await page.$('[aria-label="Close Owner fixture card"]'), null);
            await page.click('[aria-label="Open pinned Unavailable card (sample.owner-card)"]');
            await page.waitForFunction(() => document.querySelector("#os-shortcut-status").textContent.includes("no longer available"));
            assert.equal(await page.$('[aria-label="Close Owner fixture card"]'), null);
            if (out) await page.screenshot({ path: path.join(out, "agent-os-owner-layout.png"), captureBeyondViewport: false });
            await page.click("#os-restore-owner-at-sign-in");
            await page.click("#os-save-owner-layout");
            await page.waitForFunction(() => document.getElementById("os-owner-layout-status").textContent === "Saved the current layout.");
        } finally { await newContext.close(); }
        const optedIn = await browser.createBrowserContext();
        try {
            const page = await optedIn.newPage();
            await login(page, app.base);
            await page.waitForSelector('[aria-label="Close Owner fixture project"]');
            assert.equal(await page.$eval("#os-owner-layout-status", node => node.textContent), "Restored the saved layout.");
            assert.equal(await page.$eval("#os-restore-owner-at-sign-in", node => node.checked), true);
            assert.equal(await page.$eval("#os-space", node => node.value), "space-2");
        } finally { await optedIn.close(); }
        await checkProjectPinRestart(browser, out);
        console.log("Project and Activity resource shortcuts: keyboard pin and reorder, independent removal, reload and Core restart, exact scope, stale targets refused.");
        if (process.env.AGENT_OS_OWNER_A11Y === "1") await ownerAccessibility(browser, app.base, out);
        console.log("Owner-only Desktop: password session, private save, existing draft retained, fresh browser restored exact geometry and ordered current/stale pins.");
    } finally {
        if (browser) await browser.close();
        if (app) await app.close();
        fs.rmSync(store, { recursive: true, force: true });
    }
}
main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
