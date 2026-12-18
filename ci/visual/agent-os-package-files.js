"use strict";

// Local browser file picks, not uploads. No package is registered or published.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { waitFor } = require("../../test/helpers/wait-for");
const { register } = require("../../agent/os/Catalog");
const manifest = require("../../docs/agent-os/example-card.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-portable-package.js");
const admin = "test-package-files-admin-fixture";
const scoped = "test-package-files-scoped-fixture";
const areaSelector = ".os-package-files";
const fileInput = `${areaSelector} input[type=file]`;
const review = `[aria-label="Package file review"]`;
const savedName = `${manifest.id}-${manifest.version}.agent-os-package.json`;
const manifestName = `${manifest.id}-${manifest.version}.agent-os-manifest.json`;

async function readFileInto(page, filename) {
    const input = await page.waitForSelector(fileInput);
    await input.uploadFile(filename);
    await input.dispose();
}

async function waitText(page, query, expected) {
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, query, expected);
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]);
    const exec = findBrowser();
    assert(puppeteer && exec, "Requires Chrome and the optional puppeteer-core peer.");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-package-files-"));
    const downloads = fs.mkdtempSync(path.join(scratch, "downloads-"));
    const catalog = path.join(scratch, "private catalog");
    Object.assign(process.env, { AGENT_ENV_FILE: "none", PROJECTS_ROOT: path.join(scratch, "projects"),
        STRUCTURED_AI_ROOT: path.join(scratch, "system"), AGENT_OS_DECLARATIVE_CATALOG: catalog,
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [], permissions: ["project:read"] } }) });
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 7000 }));
    let app, browser;
    try {
        register(catalog, manifest, { actor: "fixture", correlationId: "files-fixture" });
        const catalogFile = path.join(catalog, "catalog.json");
        const original = fs.readFileSync(catalogFile);
        const chosen = path.join(scratch, "static manifest.json");
        const home = path.join(scratch, "local widget.json");
        const linked = path.join(scratch, "unsupported source widget.json");
        fs.writeFileSync(chosen, JSON.stringify(manifest));
        const homeDefinition = { id: "project-recap", title: "Project recap", text: "Synthetic text widget café", display: "block", section: "Team" };
        fs.writeFileSync(home, JSON.stringify(homeDefinition));
        fs.writeFileSync(linked, JSON.stringify({ ...homeDefinition, source: { url: "https://example.invalid/fixture" } }));
        const invalid = path.join(scratch, "wrong checksum.json");
        const cliFile = path.join(scratch, "origin.agent-os-package.json");
        const id = run("preview-export", catalog, manifest.id, manifest.version);
        run("export", catalog, manifest.id, manifest.version, cliFile, "--expect-sha256", id.sha256);
        const damaged = JSON.parse(fs.readFileSync(cliFile, "utf8"));
        damaged.sha256 = "0".repeat(64);
        fs.writeFileSync(invalid, JSON.stringify(damaged));

        app = await bootApp(admin);
        browser = await launch(puppeteer, exec);
        const context = await browser.createBrowserContext({ downloadBehavior: { policy: "allow", downloadPath: downloads } });
        try {
            const page = await context.newPage();
            await page.setViewport({ width: 1250, height: 860 });
            page.setDefaultTimeout(7000);
            const errors = [], requests = [];
            await page.evaluateOnNewDocument(() => {
                window.revokedPackageFiles = [];
                const revoke = URL.revokeObjectURL.bind(URL);
                URL.revokeObjectURL = value => { window.revokedPackageFiles.push(value); revoke(value); };
            });
            page.on("pageerror", error => errors.push(error.message));
            page.on("request", request => requests.push([request.url(), request.method()]));
            await page.goto(`${app.base}/desktop.html?token=${scoped}`, { waitUntil: "load" });
            await page.locator('[data-built-in="built-in:package-files"]').click();
            await page.waitForNetworkIdle({ idleTime: 200 });
            requests.length = 0;
            async function prepareAndSave(name) {
                const button = `${review} > button`;
                await page.locator(button).click();
                const save = `${review} > a:not([hidden])`;
                const href = await page.$eval(save, a => a.href);
                assert.match(href, /^blob:/);
                assert.equal(await page.$eval(save, a => a.download), name);
                assert.equal(await page.$eval(save, a => a === document.activeElement), true);
                await page.locator(save).click();
                const file = path.join(downloads, name);
                await waitFor(() => fs.existsSync(file), { timeoutMs: 2500, label: "local browser download" });
                return file;
            }
            await readFileInto(page, chosen);
            await waitText(page, `${review} h3`, manifest.name);
            assert.equal(await page.$eval(`${review} pre`, node => node.textContent), manifest.view.body);
            assert.equal(await page.$(`${review} a[href]`), null);
            if (out) {
                await page.$eval(areaSelector, node => { node.closest(".os-pane").scrollTop = 0; });
                await page.screenshot({ path: path.join(out, "agent-os-package-files-review.png") });
            }
            const result = await prepareAndSave(savedName);
            const verified = run("inspect", result);
            assert.equal(verified.sha256, id.sha256, "exact installed/CLI manifest and browser selection yield the same package checksum");
            assert.deepEqual(verified.definition, id.definition);
            const originalLink = await page.$eval(`${review} a`, a => a.href);
            await readFileInto(page, invalid);
            await waitText(page, `${areaSelector} > [role=status]`, "No copy was created");
            assert.equal(await page.$(`${review} a[href]`), null);
            // Probe revocation without creating a network call to Core.
            assert.equal(await page.evaluate(url => fetch(url).then(() => true, () => false), originalLink), false);
            assert(requests.every(([url]) => !url.startsWith(app.base)));
            requests.length = 0;
            await readFileInto(page, cliFile);
            await waitText(page, `${areaSelector} > [role=status]`, "Checksum verified");
            const restored = await prepareAndSave(manifestName);
            assert.deepEqual(JSON.parse(fs.readFileSync(restored, "utf8")), { ...manifest, lifecycle: { mode: "operator-managed", autoStart: false } });
            const originalManifestLink = await page.$eval(`${review} a`, node => node.href);
            const choice = `${review} .os-package-restore-target input`;
            await page.type(choice, "Wrong ID!");
            await waitText(page, `${areaSelector} > [role=status]`, "No copy is ready");
            assert.equal(await page.$eval(`${review} > button`, node => node.disabled), true);
            assert.equal(await page.$(`${review} a[href]`), null);
            assert.equal(await page.evaluate(value => window.revokedPackageFiles.includes(value), originalManifestLink), true);
            const alternate = "restored.fixture-card";
            await page.$eval(choice, input => {
                input.value = "";
                input.dispatchEvent(new Event("input", { bubbles: true }));
            });
            await page.type(choice, alternate);
            await waitText(page, `${review} .os-package-restore-target`, `Output manifest ID: ${alternate}`);
            await waitText(page, `${review} > p`, `Source ID: ${manifest.id}`);
            const alternative = await prepareAndSave(`${alternate}-${manifest.version}.agent-os-manifest.json`);
            assert.deepEqual(JSON.parse(fs.readFileSync(alternative, "utf8")), { ...manifest, id: alternate, lifecycle: { mode: "operator-managed", autoStart: false } });
            assert.deepEqual(fs.readFileSync(catalogFile), original);
            if (out) {
                await page.$eval(review, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
                await page.screenshot({ path: path.join(out, "agent-os-package-files-restore-wide.png") });
            }

            await readFileInto(page, home);
            await waitText(page, `${review} h3`, "Project recap");
            await waitText(page, `${review} pre`, "Synthetic text widget café");
            const widgetId = `imported.widget.${Buffer.from("project-recap").toString("hex")}`;
            const widgetCopy = await prepareAndSave(`${widgetId}-1.0.0.agent-os-package.json`);
            assert.equal(run("inspect", widgetCopy).definition.type, "widget");
            await readFileInto(page, linked);
            await waitText(page, `${areaSelector} > [role=status]`, "without source connections");
            assert.equal(await page.$(`${review} a[href]`), null);
            await page.setViewport({ width: 390, height: 830 });
            await readFileInto(page, cliFile);
            await waitText(page, `${review} h3`, manifest.name);
            await waitText(page, `${review} .os-package-restore-target`, `Output manifest ID: ${manifest.id}`);
            await page.type(`${review} .os-package-restore-target input`, "restored.phone-copy");
            const previewFits = await page.$eval(review, node => {
                const button = node.querySelector("button").getBoundingClientRect();
                const pane = node.closest(".os-pane").getBoundingClientRect();
                const input = node.querySelector("input[type=text]").getBoundingClientRect();
                return button.left >= pane.left && button.right <= pane.right && button.height >= 44 &&
                    input.left >= pane.left && input.right <= pane.right && input.height >= 44;
            });
            assert(previewFits, "preparation control fits a narrow window with a full touch target");
            if (out) {
                await page.$eval(`${review} .os-package-restore-target`, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
                await page.screenshot({ path: path.join(out, "agent-os-package-files-phone.png") });
            }
            assert.deepEqual(requests, [], "choosing, previewing and downloading package files made no HTTP requests");
            assert.deepEqual(errors, []);
            assert.deepEqual(fs.readFileSync(catalogFile), original, "scoped browser use never consulted or changed the catalog");
        } finally { await context.close(); }
        console.log("Chrome: scoped local-only package files, browser-to-CLI and CLI-to-browser round-trip, reviewed alternate restore ID, source-free widget, damaged checksum refusal, no requests or registry changes.");
    } finally {
        try { await browser?.close(); } finally { try { await app?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); } }
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
