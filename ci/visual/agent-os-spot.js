"use strict";

const assert = require("assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const catalog = require("../../agent/os/Catalog");
const { manifestForWidget } = require("../../agent/os/WidgetImport");
const card = require("../../docs/agent-os/example-card.json");
const provider = require("../../docs/agent-os/example-service.json");
const consumer = require("../../docs/agent-os/example-service-card.json");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { wavFixture, checkAudio, checkVideo, seedWebp, checkWebp } = require("./agent-os-media");
const { checkScopedNotifications, checkWorkerNotices } = require("./agent-os-notifications");
const { checkShortcuts, checkScopedActivityShortcut } = require("./agent-os-shortcuts");
const { checkEditor } = require("./agent-os-editor");
const { seedValidation, checkValidation, seedProjectValidation, checkProjectValidation } = require("./agent-os-worker");
const { terminalFixture, checkTerminalWindow } = require("./agent-os-terminal");
const { checkDesktopResilience } = require("./agent-os-desktop-resilience");
const { checkWindowManager } = require("./agent-os-window-manager");
const { checkTaskbar } = require("./agent-os-taskbar");
const { checkSpaces } = require("./agent-os-spaces");
const { checkFileList } = require("./agent-os-file-list");

const primary = "test-agent-os-fixture-primary-long";
const limited = "test-agent-os-fixture-scoped-long";
const ids = ["prj-logbook", "prj-calendar"];
const fixtureJobs = [{ job_id: "a0000000-0000-4000-8000-000000000012", project_id: ids[0], status: "done" },
    { job_id: "b0000000-0000-4000-8000-000000000034", project_id: ids[1], status: "planned" }];

async function fixtures(base, widgetSource) {
    const widget = await fetch(`${base}/api/dashboard/widgets/example-note`, { method: "PUT", headers: {
        "authorization": `Bearer ${primary}`, "content-type": "application/json"
    }, body: JSON.stringify({ title: "Desktop fixture", text: "Widget text from the existing store" }) });
    assert.equal(widget.status, 200, await widget.text());
    const counter = await fetch(`${base}/api/dashboard/widgets/example-counter`, { method: "PUT", headers: {
        "authorization": `Bearer ${primary}`, "content-type": "application/json"
    }, body: JSON.stringify({ title: "Fixture counter", source: { url: widgetSource, refresh: 60 }, fields: [{ label: "Count", path: "count", format: "number" }] }) });
    assert.equal(counter.status, 200, await counter.text());
    for (const [i, name] of ["Logbook", "Calendar"].entries()) {
        const result = await fetch(`${base}/api/projects`, { method: "POST", headers: {
            "authorization": `Bearer ${primary}`, "content-type": "application/json"
        }, body: JSON.stringify({ id: ids[i], name, folder: `sample-${i}`, createIfMissing: true, autoStart: false }) });
        const payload = await result.json();
        assert.equal(result.status, 201, JSON.stringify(payload));
        assert.equal(path.resolve(payload.project.rootPath), path.resolve(process.env.PROJECTS_ROOT, `sample-${i}`, "files"));
        const runtime = require("../../agent/agent");
        const { dataRoot } = runtime.projects.createProjectContext(payload.project);
        await runtime.eventstore.appendToRoot({ project_id: ids[i], type: "approval:resolved", at: Date.now() - 10000,
            id: `fixture-approval-${ids[i]}`, approved: i === 0, tool: "private-visual-approval-fixture" }, dataRoot);
        const folder = path.join(payload.project.rootPath, "preview-fixture");
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, "sample.txt"), `${name} fixture text`);
        for (const filename of ["preview.png", "preview.jpg", "preview.webm"]) {
            fs.copyFileSync(path.resolve(__dirname, "../../test/agent-os/fixtures", filename), path.join(folder, filename));
        }
        seedWebp(folder);
        fs.writeFileSync(path.join(folder, "unavailable.png"), "This fixture is text, not an image.");
        fs.writeFileSync(path.join(folder, "preview.wav"), wavFixture(i + 3));
        const invalidWav = wavFixture(1);
        invalidWav.writeUInt16LE(7, 20); // Format is not PCM.
        fs.writeFileSync(path.join(folder, "unavailable.wav"), invalidWav);
        fs.writeFileSync(path.join(folder, "oversize.wav"), Buffer.alloc(2 * 1024 * 1024 + 1));
        fs.writeFileSync(path.join(folder, "unavailable.webm"), fs.readFileSync(path.join(folder, "preview.webm")).subarray(0, 200));
        const agentDir = path.join(payload.project.rootPath, ".agent", "agents");
        fs.mkdirSync(agentDir, { recursive: true });
        const agentName = name.toLowerCase() + "-fixture";
        fs.writeFileSync(path.join(agentDir, `${agentName}.md`), `---\nname: ${agentName}\ndescription: A local browser fixture\ntools: []\n---\nReturn a short summary when manually asked.\n`);
        const ctx = require("../../agent/projects/ProjectContext").createProjectContext(payload.project);
        const memoryRoot = ctx.dataRoot;
        const relative = path.relative(path.dirname(process.env.PROJECTS_ROOT), memoryRoot);
        assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
        fs.mkdirSync(memoryRoot, { recursive: true });
        fs.writeFileSync(path.join(memoryRoot, "memory.json"), JSON.stringify({ version: 1, updated_at: "2026-12-17T00:00:00Z", facts: ["Only counts should appear in the view"] }));
    }
    for (const projectId of ids) {
        for (const name of ["preview.wav", "preview.webm", "preview-lossy.webp"]) {
            const query = new URLSearchParams({ projectId, path: `preview-fixture/${name}` });
            assert.equal((await fetch(`${base}/api/files/download?${query}`, { headers: { authorization: `Bearer ${limited}` } })).status, 403);
        }
    }
}

async function desktop(browser, base, width, height, image) {
    const page = await browser.newPage();
    const desktopUrl = `${base}/desktop.html`;
    await page.setViewport({ width, height, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(desktopUrl, { waitUntil: "load" });
    await page.waitForSelector("#consoleLogin:not([hidden])");
    assert.equal(await page.$("#os-apps button"), null);
    await page.goto(`${desktopUrl}?token=${limited}`, { waitUntil: "load" });
    await page.waitForSelector("#os-projects .os-project-open");
    assert.deepEqual(await page.$$eval("#os-projects .os-project-open", nodes => nodes.map(node => node.textContent)), ["Logbook"]);
    assert.deepEqual(await page.$$eval("#os-projects .os-project-pin", nodes => nodes.map(node => node.getAttribute("aria-label"))), ["Pin project Logbook"]);
    assert.equal(new URL(page.url()).searchParams.has("token"), false);
    assert.deepEqual(await page.$$eval("#os-apps button", nodes => nodes.map(node => node.textContent)), ["Getting started", "Console", "Widgets", "Notifications", "System", "Terminal", "File Manager", "Package Files"]);
    await checkScopedNotifications(page, base, ids, image && width >= 700 && path.dirname(image));
    await page.click('#os-apps [data-built-in="built-in:system"]');
    await page.waitForFunction(() => document.querySelector(".os-window.is-active [role='status']")?.textContent.startsWith("Health:"));
    await page.click(".os-system-details summary");
    await page.waitForFunction(() => document.querySelector(".os-system-details [role='status']")?.textContent.includes("admin console session"));
    assert.equal(await page.$(".os-system-details li"), null);
    await page.click('[aria-label="Close System"]');
    await page.click('#os-apps [data-built-in="built-in:terminal"]');
    await page.waitForSelector(".os-terminal .terminal-error", { visible: true });
    assert.equal(await page.$eval(".os-terminal .terminal-new", button => button.disabled), true);
    await page.click('[aria-label="Close Terminal"]');
    const initialTheme = await page.$eval("#os-theme", node => node.getAttribute("aria-label"));
    await page.click("#os-theme");
    assert.notEqual(await page.$eval("#os-theme", node => node.getAttribute("aria-label")), initialTheme);
    await page.type("#os-search", "Logbook");
    assert.equal(await page.$("#os-apps button"), null);
    await page.click("#os-projects .os-project-open");
    assert.equal(await page.$eval(".os-pane a", node => node.getAttribute("href")), "/console?project=prj-logbook");
    await page.click(".os-project-files summary");
    await page.waitForFunction(() => document.querySelector(".os-project-files p")?.textContent.includes("Files are unavailable"));
    await page.click(".os-project-files summary");
    await page.click(".os-project-agents summary");
    await page.waitForFunction(() => document.querySelector(".os-project-agents li")?.textContent === "logbook-fixture");
    assert.deepEqual(await page.$$eval(".os-project-agents li", rows => rows.map(row => row.textContent)), ["logbook-fixture"]);
    await page.click(".os-project-agents summary");
    await page.click(".os-project-jobs summary");
    await page.waitForFunction(id => document.querySelector(".os-project-jobs li")?.textContent === `Done · ${id}`, {}, fixtureJobs[0].job_id);
    assert.deepEqual(await page.$$eval(".os-project-jobs li", rows => rows.map(row => row.textContent)), [`Done · ${fixtureJobs[0].job_id}`]);
    await page.click(".os-project-jobs summary");
    await page.click(".os-project-worker-validation summary");
    await page.waitForFunction(() => document.querySelector(".os-project-worker-validation [role='status']")?.textContent === "Unavailable in this session.");
    assert.equal(await page.$(".os-project-worker-validation li"), null);
    await page.click(".os-project-worker-validation summary");
    await page.click(".os-project-sessions summary");
    await page.waitForFunction(() => document.querySelector(".os-project-sessions [role='status']")?.textContent === "No saved sessions for this project.");
    await page.click(".os-project-sessions summary");
    await page.click(".os-project-memory summary");
    await page.waitForFunction(() => document.querySelector(".os-project-memory [role='status']")?.textContent.includes("unavailable for this session"));
    await page.click(".os-project-memory summary");
    await checkScopedActivityShortcut(page, base, ids, limited);
    await page.$eval("#os-search", input => { input.value = ""; input.dispatchEvent(new InputEvent("input", { bubbles: true })); });
    await page.click('#os-apps [data-built-in="built-in:welcome"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 2);
    const current = ".os-window.is-active";
    if (width >= 700) {
        const bounds = selector => page.$eval(selector, node => node.getBoundingClientRect().toJSON());
        const initial = await bounds(current);
        const frame = await bounds(`${current} .os-title h2`);
        await page.mouse.move(frame.x + 10, frame.y + 8);
        await page.mouse.down();
        await page.mouse.move(frame.x + 140, frame.y + 48, { steps: 5 });
        await page.mouse.up();
        const moved = await bounds(current);
        assert.ok(moved.x > initial.x && moved.y > initial.y);
        await page.focus(`${current} .os-resize`);
        await page.keyboard.press("ArrowRight");
        assert.ok((await bounds(current)).width > moved.width);
        await page.click(`${current} .os-max`);
        assert.equal(Math.round((await bounds(current)).width), Math.round((await bounds("#os-windows")).width));
        await page.click(`${current} .os-max`);
    }
    await page.click('[aria-label="Minimize Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 1);
    await page.click('#os-taskbar [data-window-title="Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.click(`${current} .os-pin-control`);
    assert.ok(await page.$('#os-pins [aria-label="Open pinned Getting started"]'));
    await page.click('#os-apps [data-built-in="built-in:console"]');
    await page.click(`${current} .os-pin-control`);
    await page.click('[aria-label="Close Console"]');
    await page.click("#os-pin-manager summary");
    await page.click('[aria-label="Move Console earlier"]');
    const pinned = () => page.$$eval("#os-pins button", items => items.map(item => item.textContent));
    assert.deepEqual(await pinned(), ["Console", "Getting started"]);
    await page.click("#os-pin-manager summary");
    if (image) await page.screenshot({ path: image, fullPage: true });
    await page.click('[aria-label="Close Getting started"]');
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 1);
    await page.click('#os-pins [aria-label="Open pinned Getting started"]');
    await page.click("#os-space-tools summary");
    await page.click("#os-add-space");
    assert.equal(await page.$eval("#os-space", node => node.value), "space-2");
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 0);
    await page.select("#os-space", "space-1");
    await page.click('#os-taskbar [data-window-title="Getting started"]');
    await page.click('#os-taskbar [data-window-title="Getting started"]');
    await page.select("#os-move", "space-2");
    assert.equal(await page.$$eval(".os-window:not([hidden])", nodes => nodes.length), 1);
    await page.select("#os-space", "space-2");
    assert.equal(await page.$eval(".os-window.is-active h2", node => node.textContent), "Getting started");
    assert.equal(await page.evaluate(() => window.sessionStorage.getItem("structured-ai:desktop-preview:v1").includes("prj-logbook")), false);
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector('.os-window.is-active');
    assert.equal(await page.$eval("#os-space", node => node.value), "space-2");
    assert.equal(await page.$eval(".os-window.is-active h2", node => node.textContent), "Getting started");
    await page.click("#os-space-tools summary");
    await page.click("#os-remove-space");
    assert.equal(await page.$eval("#os-space", node => node.value), "space-1");
    assert.equal(await page.$eval(".os-window.is-active h2", node => node.textContent), "Getting started");
    assert.deepEqual(await pinned(), ["Console", "Getting started"]);
    await page.click('#os-pins [aria-label="Open pinned Console"]');
    await page.click("#os-pin-manager summary");
    await page.click('[aria-label="Remove shortcut for Console"]');
    assert.deepEqual(await pinned(), ["Getting started"]);
    assert.ok(await page.$('[aria-label="Close Console"]'));
    assert.deepEqual(errors, []);
    await page.close();
}

async function installedCard(browser, base, image, noteImage, fileImage, widgetRequests, widgetImage, decisionImage) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        await page.evaluateOnNewDocument(() => {
            const revoke = URL.revokeObjectURL.bind(URL);
            window.revokedPreviewUrls = [];
            URL.revokeObjectURL = url => { window.revokedPreviewUrls.push(url); revoke(url); };
        });
        await page.goto(`${base}/desktop.html?token=${primary}`, { waitUntil: "load" });
        await page.waitForSelector("#os-cards button");
        assert.deepEqual(await page.$$eval("#os-cards button", nodes => nodes.map(node => node.textContent)), ["Imported Widget", "Disabled Card (disabled)", "Service Card", "Welcome Card"]);
        assert.equal(await page.$eval("#os-cards button:nth-child(2)", node => node.disabled), true);
        await page.click("#os-cards button:first-child"); await page.waitForSelector('[aria-label="Close Imported Widget"]');
        assert.equal(await page.$eval(".os-window.is-active .os-pane p", node => node.textContent), "Fixture from the static widget import");
        if (widgetImage) await page.screenshot({ path: widgetImage, fullPage: true });
        await page.click('[aria-label="Close Imported Widget"]');
        await page.click("#os-cards button:nth-child(3)"); await page.waitForSelector('[aria-label="Close Service Card"]');
        assert.equal(await page.$eval(".os-window.is-active .os-pane p", node => node.textContent), provider.view.body);
        await page.click('[aria-label="Close Service Card"]');
        await page.click('#os-apps [data-built-in="built-in:system"]');
        await page.click(".os-system-details summary");
        await page.waitForFunction(() => [...document.querySelectorAll(".os-system-details li")].some(row => row.textContent.startsWith("MAX_ITERATIONS:")));
        assert.match(await page.$eval(".os-system-details [role='status']", node => node.textContent), /Current web server process:.* RSS.*Worker metrics are not included/);
        if (image) await page.screenshot({ path: path.join(path.dirname(image), "agent-os-system.png"), fullPage: true });
        await checkValidation(page, image && path.dirname(image));
        await page.click('[aria-label="Close System"]');
        await page.click("#os-cards button:last-child"); await page.waitForSelector('[aria-label="Close Welcome Card"]');
        assert.equal(await page.$eval(".os-window .os-pane p", node => node.textContent), card.view.body);
        assert.equal(await page.$(".os-window .os-pane a"), null);
        if (image) await page.screenshot({ path: image, fullPage: true });
        const checked = [];
        const active = ".os-window.is-active";
        for (const [index, id] of [ids[1], ids[0]].entries()) {
            await page.click(`#os-projects .os-project-row:nth-child(${index + 1}) .os-project-open`);
            const expected = `${base}/api/projects/${id}/desktop-summary`;
            const response = page.waitForResponse(res => res.url() === expected);
            await page.click(`${active} .os-project-activity summary`);
            assert.equal((await response).status(), 200);
            const panel = `${active} .os-project-activity [role="status"]`;
            await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes("0 queued"), {}, panel);
            const jobs = `${active} .os-project-jobs`;
            await page.click(`${jobs} summary`);
            const expectedJob = fixtureJobs.find(row => row.project_id === id);
            await page.waitForFunction((selector, job) => document.querySelector(`${selector} li`)?.textContent.endsWith(job), {}, jobs, expectedJob.job_id);
            assert.equal(await page.$$eval(`${jobs} li`, rows => rows.length), 1);
            if (fileImage && id === ids[0]) {
                await page.click('[aria-label="Maximize Logbook"]');
                await page.$eval(jobs, panel => panel.scrollIntoView({ block: "center" }));
                await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-jobs.png"), captureBeyondViewport: false });
                await page.click('[aria-label="Restore Logbook"]');
            }
            await page.click(`${jobs} summary`);
            await checkProjectValidation(page, id === ids[0], fileImage && path.dirname(fileImage));
            const memory = `${active} .os-project-memory`;
            await page.click(`${memory} summary`);
            await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes("Facts: 1"), {}, memory);
            assert.ok(!(await page.$eval(memory, node => node.textContent.includes("Only counts should appear"))));
            if (fileImage && id === ids[0]) {
                await page.click('[aria-label="Maximize Logbook"]');
                await page.$eval(memory, panel => panel.scrollIntoView({ block: "center" }));
                await page.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-memory.png"), captureBeyondViewport: false });
                await page.click('[aria-label="Restore Logbook"]');
            }
            await page.click(`${memory} summary`);
            const files = `${active} .os-project-files`;
            await page.click(`${files} summary`);
            await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} li button`)].some(button => button.textContent === "preview-fixture/"), {}, files);
            const folder = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} li button`)].find(button => button.textContent === "preview-fixture/"), {}, files);
            await folder.asElement().click();
            const clickFile = async name => {
                const result = await page.waitForFunction((selector, filename) => [...document.querySelectorAll(`${selector} li button`)].find(button => button.textContent === filename), {}, files, name);
                return result.asElement().click();
            };
            await clickFile("sample.txt");
            await page.waitForFunction((selector, expected) => document.querySelector(`${selector} pre`)?.textContent === expected, {}, files,
                id === ids[0] ? "Logbook fixture text" : "Calendar fixture text");
            if (id === ids[0]) await checkEditor(context, base, id, ids[1], await page.$eval(`${files} .os-file-content a`, link => link.getAttribute("href")), fileImage && path.dirname(fileImage), limited);
            const audioUrl = await checkAudio({ page, files, clickFile, fileImage, isLogbook: id === ids[0], reopen: () => page.click(`#os-projects .os-project-row:nth-child(${index + 1}) .os-project-open`) });
            await clickFile("unavailable.png");
            assert.equal(await page.evaluate(url => window.revokedPreviewUrls.includes(url), audioUrl), true);
            await page.waitForFunction(selector => document.querySelector(`${selector} .os-file-content`)?.textContent.startsWith("Image unavailable"), {}, files);
            const videoUrl = id === ids[0] ? await checkVideo({ page, files, clickFile, fileImage }) : null;
            if (id === ids[0]) await checkWebp({ page, files, clickFile, fileImage });
            for (const file of ["preview.jpg", "preview.png"]) {
                await clickFile(file);
                await page.waitForFunction((selector, name) => { const image = document.querySelector(`${selector} img`); return image?.alt === name && image.naturalWidth === 132; }, {}, files, file);
                assert.equal(await page.$eval(`${files} img`, img => img.naturalHeight), 88);
            }
            if (videoUrl) assert.equal(await page.evaluate(url => window.revokedPreviewUrls.includes(url), videoUrl), true);
            const zoom = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].find(button => button.textContent === "Zoom image"), {}, files);
            await zoom.asElement().click();
            assert.equal(await page.$eval(`${files} img`, image => image.style.width), "264px");
            assert.equal(await page.$eval(`${files} a`, link => link.getAttribute("href")), `/console?project=${id}&open=project-folder&folder=preview-fixture`);
            checked.push(id);
        }
        assert.deepEqual(checked, [ids[1], ids[0]]);
        const handoff = await context.newPage();
        try {
            const address = '/console?project=prj-logbook&open=files';
            await handoff.goto(base + address, { waitUntil: "load" });
            await handoff.waitForSelector(".files-modal");
            assert.equal(new URL(handoff.url()).searchParams.get("project"), ids[0]);
        } finally { await handoff.close(); }
        if (fileImage) {
            await page.click('[aria-label="Maximize Logbook"]');
            await page.click('.os-window.is-active .os-project-activity summary');
            await page.$eval('.os-window.is-active .os-pane', pane => { pane.scrollTop = 0; });
            await page.waitForFunction(() => {
                const pane = document.querySelector('.os-window.is-active .os-pane').getBoundingClientRect();
                const image = document.querySelector('.os-window.is-active .os-file-content img').getBoundingClientRect();
                return image.top >= pane.top && image.bottom <= pane.bottom;
            });
            await page.screenshot({ path: fileImage, captureBeyondViewport: false });
            const frame = await page.$('.os-window.is-active .os-file-content');
            await frame.screenshot({ path: path.join(path.dirname(fileImage), "agent-os-image-detail.png") });
            await page.click('[aria-label="Restore Logbook"]');
        }
        await page.click('#os-apps [data-built-in="built-in:widgets"]');
        await page.waitForFunction(() => document.querySelector(".os-widget-list")?.textContent.includes("Widget text from the existing store"));
        assert.equal(widgetRequests.count, 0);
        const widgetButton = await page.waitForFunction(() => [...document.querySelectorAll(".os-widget-list article")]
            .find(item => item.querySelector("h4")?.textContent === "Fixture counter")?.querySelector("button"));
        await widgetButton.asElement().click();
        await page.waitForFunction(() => [...document.querySelectorAll(".os-widget-list dd")].some(item => item.textContent === "17"));
        assert.equal(widgetRequests.count, 1);
        await page.click('[aria-label="Close Widgets"]');
        await page.click('#os-apps [data-built-in="built-in:notes"]');
        const textarea = ".os-notes textarea:not([disabled])";
        await page.waitForSelector(textarea);
        await page.type(textarea, "Sample note");
        await page.waitForFunction(() => document.querySelector(".os-notes [role='status']")?.textContent === "Unsaved changes");
        await page.click(".os-note-actions button:first-child");
        await page.waitForFunction(() => document.querySelector(".os-notes [role='status']")?.textContent === "Saved.");
        await page.click('[aria-label="Close Notes"]');
        await page.click('#os-apps [data-built-in="built-in:notes"]');
        await page.waitForSelector(textarea);
        assert.equal(await page.$eval(textarea, node => node.value), "Sample note");
        if (noteImage) {
            await page.click('[aria-label="Maximize Notes"]');
            await page.screenshot({ path: noteImage, fullPage: true });
        }
        await page.type(textarea, " with draft");
        const decision = ".os-note-decision:not([hidden])";
        await page.click('[aria-label="Close Notes"]');
        await page.waitForSelector(decision);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Keep editing");
        if (decisionImage) await page.screenshot({ path: decisionImage, fullPage: true });
        await page.click(`${decision} button:first-of-type`);
        await page.waitForFunction(() => document.querySelector(".os-notes textarea")?.value.endsWith(" with draft"));
        await page.click(".os-note-actions button:last-child");
        await page.click(`${decision} button:last-of-type`);
        await page.waitForFunction(() => document.querySelector(".os-notes textarea")?.value === "Sample note");
        await page.type(textarea, " other draft");
        await page.click('[aria-label="Close Notes"]');
        await page.click(`${decision} button:last-of-type`);
        await page.waitForSelector(".os-notes", { hidden: true });
    } finally {
        await context.close();
    }
}

async function catalogueSearch(browser, base, store, out) {
    const meta = { actor: "fixture", correlationId: "browser-search" };
    for (let index = 0; index < 50; index++) {
        const suffix = String(index).padStart(2, "0");
        catalog.register(store, { ...card, id: `fill.card-${suffix}`, name: `Filler Card ${suffix}` }, meta);
    }
    catalog.register(store, { ...card, id: "zz.search-key", name: "Beyond page one" }, meta);
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        await page.goto(`${base}/desktop.html?token=${primary}`, { waitUntil: "load" });
        await page.waitForSelector("#os-more-cards:not([hidden])");
        const list = () => page.$$eval("#os-cards button", nodes => nodes.map(node => node.textContent));
        const pageOne = await list();
        assert.equal(pageOne.length, 50);
        assert.ok(!pageOne.includes("Beyond page one"));
        const search = text => page.$eval("#os-search", (current, query) => {
            current.value = query;
            current.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }, text);
        await page.click('#os-apps [data-built-in="built-in:notifications"]');
        await page.click(".os-package-history summary");
        await page.waitForFunction(() => document.querySelector(".os-package-history li")?.textContent.includes("Installed: zz.search-key"));
        assert.match(await page.$eval(".os-package-history li", node => node.textContent), /Actor: fixture.*Package catalog/);
        if (out) {
            await page.click('[aria-label="Maximize Notifications"]');
            await page.screenshot({ path: path.join(out, "agent-os-package-history.png"), captureBeyondViewport: false });
        }
        await page.click('[aria-label="Find zz.search-key in launcher"]');
        await page.waitForFunction(() => document.querySelector("#os-cards button")?.textContent === "Beyond page one");
        assert.equal(await page.$eval("#os-search", input => input.value), "zz.search-key");
        await checkWorkerNotices(page, out);
        await page.click('[aria-label="Close Notifications"]');
        await search("Beyond page one");
        await page.waitForFunction(() => document.querySelector("#os-cards button")?.textContent === "Beyond page one");
        assert.deepEqual(await list(), ["Beyond page one"]);
        await search("no match expected");
        await page.waitForFunction(() => document.querySelector("#os-card-status")?.textContent === "No installed cards or widgets match.");
        assert.deepEqual(await list(), []);
        const byId = page.waitForResponse(res => new URL(res.url()).searchParams.get("q") === "zz.search-key");
        await search("zz.search-key");
        assert.equal((await byId).status(), 200);
        await page.waitForSelector("#os-cards button");
        await page.click("#os-cards button");
        await page.waitForFunction(() => document.querySelector(".os-window.is-active h2")?.textContent === "Beyond page one");
        if (out) await page.screenshot({ path: path.join(out, "agent-os-catalog-search.png"), captureBeyondViewport: false });
        await search("");
        await page.waitForSelector("#os-more-cards:not([hidden]):not([disabled])");
        await page.click("#os-more-cards");
        await page.waitForFunction(() => [...document.querySelectorAll("#os-cards button")].some(node => node.textContent === "Beyond page one"));
        assert.equal((await list()).length, 55);
    } finally { await context.close(); }
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]);
    const executable = findBrowser();
    assert.ok(puppeteer && executable, "Desktop browser smoke requires the same optional puppeteer-core and Chrome as the other browser gates.");
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [limited]: { allowedProjects: [ids[0]], permissions: ["project:read"] } });
    const store = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-browser-cards-"));
    process.env.STRUCTURED_AI_ROOT = path.join(store, "system");
    process.env.PROJECTS_ROOT = path.join(store, "projects");
    process.env.CONSOLE_FILE_MANAGER_ENABLED = "true";
    process.env.CONSOLE_FILE_LIST_MAX = "130"; // Exercise the existing server truncation on disposable files.
    process.env.CONSOLE_TERMINAL_ENABLED = "true";
    process.env.CONSOLE_TERMINAL_MAX_SESSIONS = "2";
    process.env.DASHBOARD_PRIVATE_SOURCES = "true"; // Only for the isolated loopback fixture.
    const widgetRequests = { count: 0 };
    const terminal = terminalFixture();
    const source = http.createServer((_req, res) => {
        widgetRequests.count++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ count: 17 }));
    });
    await new Promise(resolve => source.listen(0, "127.0.0.1", resolve));
    let app;
    try {
        app = await bootApp(primary, { terminal: terminal.options, seedDataHome(home) {
            fs.writeFileSync(path.join(home, "console-jobs.json"), JSON.stringify({ version: 1,
                records: fixtureJobs.map(record => ({ ...record, finished_at: 1797525792000 })) }));
        } });
        process.env.AGENT_OS_DECLARATIVE_CATALOG = store;
        process.env.AGENT_OS_ENABLE_NOTES = "1";
        const meta = { actor: "fixture", correlationId: "browser-card" };
        catalog.register(store, card, meta);
        const disabled = { ...card, id: "sample.disabled-card", name: "Disabled Card" };
        catalog.register(store, disabled, meta);
        catalog.setEnabled(store, disabled, false, meta);
        catalog.register(store, consumer, meta);
        catalog.register(store, provider, meta);
        catalog.serviceAccess(store, consumer, true, meta);
        const widget = manifestForWidget({ id: "legacy-widget", title: "Imported Widget", section: "Notes", text: "Fixture from the static widget import" }, "legacy-widget");
        catalog.register(store, widget, meta);
        await seedValidation(store);
        await seedProjectValidation(store, ids);
        await fixtures(app.base, `http://127.0.0.1:${source.address().port}/widget`);
        // A fresh context per size also checks the unauthenticated entry point.
        for (const [name, width, height] of [["wide", 1280, 820], ["phone", 390, 844]]) {
            const browser = await launch(puppeteer, executable);
            try {
                await desktop(browser, app.base, width, height, out && path.join(out, `agent-os-${name}.png`));
                await checkTaskbar(browser, app.base, primary, name === "phone" ? 360 : width, out);
                await checkSpaces(browser, app.base, primary, name === "phone" ? 360 : width, out);
                if (name === "wide") {
                    await checkWindowManager(browser, app.base, primary, store, out);
                    await checkDesktopResilience(browser, app.base, primary, out);
                    await installedCard(browser, app.base, out && path.join(out, "agent-os-card.png"), out && path.join(out, "agent-os-notes.png"), out && path.join(out, "agent-os-files.png"), widgetRequests, out && path.join(out, "agent-os-widget.png"), out && path.join(out, "agent-os-notes-decision.png"));
                    await checkFileList(browser, app.base, { token: primary, limited, id: ids[0], out });
                    await checkShortcuts(browser, app.base, store, primary, out, { limited, ids });
                    await catalogueSearch(browser, app.base, store, out);
                    await checkTerminalWindow(browser, app.base, { token: primary, limited, projects: ids,
                        roots: ids.map((_, index) => path.resolve(process.env.PROJECTS_ROOT, `sample-${index}`, "files")), fixture: terminal, out });
                }
            }
            finally { await browser.close(); }
        }
        console.log("Agent OS desktop: sign-in gate, scope, notifications, search, cards, private Notes, legacy widgets, project activity and Worker tasks, text, image, audio and video previews, windows, all-desktop taskbar, pins, virtual desktop creation/move/removal, reload, keyboard, exact-project Desktop and Console Terminal lifecycle (fake PTY) and phone layout passed.");
    } finally {
        if (app) await app.close();
        await new Promise(resolve => source.close(resolve));
        fs.rmSync(store, { recursive: true, force: true });
    }
}
main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
