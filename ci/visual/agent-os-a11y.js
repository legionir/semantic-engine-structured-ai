"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const harness = require("./harness");
const { seedProjectValidation } = require("./agent-os-worker");
const { terminalFixture } = require("./agent-os-terminal");
const { scaleText, layoutFindings } = require("./zoom-check");
const catalog = require("../../agent/os/Catalog");
const manifest = require("../../docs/agent-os/example-card.json");
const token = "agent-os-axe-test-fixture-only";

async function prepare(page, base, theme, width) {
    await page.evaluateOnNewDocument(value => localStorage.setItem("structured-ai-theme", value), theme);
    await page.setViewport({ width, height: 820, isMobile: width < 640, hasTouch: width < 640, deviceScaleFactor: 1 });
    await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
    await page.waitForSelector("#os-cards button");
    await page.waitForSelector("#os-projects .os-project-open");
    assert.equal(await page.$eval("html", node => node.dataset.theme), theme);
    await page.click("#os-space-tools summary");
    await page.click("#os-apps button:nth-child(5)");
    await page.waitForFunction(() => document.querySelector(".os-window.is-active .os-pane > [role='status']")?.textContent.startsWith("Health:"));
    await page.click(".os-system-details summary");
    await page.waitForSelector(".os-system-details li");
}

async function main([out]) {
    const puppeteer = harness.loadModule(["puppeteer-core"]);
    const executable = harness.findBrowser();
    const { source } = require("axe-core");
    assert.ok(puppeteer && executable, "Requires the accessibility CI job's Chrome, puppeteer-core and axe-core");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-a11y-"));
    const results = [];
    let app, browser;
    const fakeTerminal = terminalFixture();
    try {
        process.env.AGENT_OS_DECLARATIVE_CATALOG = root;
        catalog.register(root, manifest, { actor: "fixture", correlationId: "a11y-smoke" });
        process.env.CONSOLE_TERMINAL_ENABLED = "1";
        app = await harness.bootApp(token, { terminal: fakeTerminal.options,
            seedDataHome(home) { process.env.PROJECTS_ROOT = path.join(home, "fixture-projects"); } });
        const fixture = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ id: "prj-fixture-a11y", name: "Sample project", folder: "sample", createIfMissing: true, autoStart: false }) });
        assert.equal(fixture.status, 201, await fixture.text());
        await seedProjectValidation(root, ["prj-fixture-a11y"]);
        browser = await harness.launch(puppeteer, executable);
        for (const theme of ["light", "dark"]) {
            for (const width of [360, 1280]) {
                for (const surface of ["System", "Notifications", "Project tuning", "Project Worker", "Terminal"]) {
                    const context = await browser.createBrowserContext();
                    try {
                        const page = await context.newPage();
                        await prepare(page, app.base, theme, width);
                        if (surface === "Notifications") {
                            await page.click('[aria-label="Close System"]');
                            await page.click("#os-apps button:nth-child(4)");
                            await page.click(".os-notice-settings summary");
                            await page.click(".os-notice-health summary");
                            await page.waitForSelector(".os-notice-health time");
                        }
                        if (surface === "Project tuning") {
                            await page.click('[aria-label="Close System"]');
                            await page.click("#os-projects .os-project-open");
                            await page.click(".os-project-settings summary");
                            await page.waitForSelector(".os-project-setting-values li");
                        }
                        if (surface === "Project Worker") {
                            await page.click('[aria-label="Close System"]');
                            await page.click("#os-projects .os-project-open");
                            await page.click(".os-project-worker-validation summary");
                            await page.waitForSelector(".os-project-worker-validation li");
                            await page.$eval(".os-project-worker-validation", node => node.scrollIntoView({ block: "center" }));
                        }
                        if (surface === "Terminal") {
                            await page.click('[aria-label="Close System"]');
                            await page.click("#os-apps [data-built-in='built-in:terminal']");
                            await page.waitForSelector(".os-terminal select", { visible: true });
                            await page.select(".os-terminal select", "prj-fixture-a11y");
                            await page.waitForSelector(".os-terminal .terminal-new:not(:disabled)");
                            await page.click(".os-terminal .terminal-new");
                            await page.waitForSelector(".os-terminal .terminal-connection.connected");
                        }
                        await page.evaluate(source);
                        const axe = await page.evaluate(async () => {
                            const report = await window.axe.run(document, { resultTypes: ["violations"] });
                            return report.violations.map(item => ({ id: item.id, impact: item.impact, targets: item.nodes.map(node => node.target.join(" ")) }));
                        });
                        let zoom;
                        if (out && width === 360 && surface === "Project tuning" && theme === "light") {
                            await page.$eval(".os-project-settings", node => node.scrollIntoView({ block: "center" }));
                            await page.screenshot({ path: path.join(path.dirname(out), "agent-os-project-tuning-360.png"), captureBeyondViewport: false });
                        }
                        if (out && width === 360 && surface === "Project Worker" && theme === "dark") {
                            const panel = await page.$(".os-project-worker-validation");
                            await panel.screenshot({ path: path.join(path.dirname(out), "agent-os-project-worker-360.png") });
                        }
                        if (width === 360) {
                            await page.evaluate(scaleText, 2);
                            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                            zoom = await page.evaluate(layoutFindings);
                        }
                        results.push({ surface, theme, width, axe, ...(zoom ? { zoom } : {}) });
                        if (surface === "Terminal") {
                            await page.click(".os-terminal button[aria-label='Stop terminal 1']");
                            await page.waitForSelector(".os-terminal .terminal-tab", { hidden: true });
                        }
                    } finally { await context.close(); }
                }
            }
        }
    } finally {
        if (browser) await browser.close();
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    for (const caseResult of results) console.log(JSON.stringify(caseResult));
    if (out) fs.writeFileSync(out, JSON.stringify({ scope: "Desktop launcher, virtual desktop controls, System, Notifications, Project tuning, Project Worker and Terminal", results }, null, 2) + "\n");
    assert.equal(results.length, 20);
    for (const { axe, zoom } of results) {
        assert.equal(axe.filter(item => ["serious", "critical"].includes(item.impact)).length, 0);
        if (zoom) assert.equal((zoom.hOverflow ? 1 : 0) + zoom.offRight.length + zoom.clipped.length, 0);
    }
}
main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
