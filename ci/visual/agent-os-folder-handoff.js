"use strict";

// Independent loopback-only Chrome fixture for the existing project Files API.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");

const admin = "test-folder-handoff-admin-token";
const limited = "test-folder-handoff-readonly-token";
const target = "prj-folder-logbook";
const sibling = "prj-folder-calendar";
const folder = "Planning & notes/café 東京";
const filename = "sample café.bin";
const original = Buffer.from([65, 255, 128, 0, 239, 187, 191, 13, 10]);
const preserved = Buffer.from("Sibling fixture unchanged");
const modal = ".files-modal";

function consoleLink(project, directory) {
    return `/console?${new URLSearchParams({ project, open: "project-folder", folder: directory })}`;
}

async function seed(base, id, name, dir) {
    const response = await fetch(`${base}/api/projects`, { method: "POST", headers: {
        authorization: `Bearer ${admin}`, "content-type": "application/json"
    }, body: JSON.stringify({ id, name, folder: dir, createIfMissing: true, autoStart: false }) });
    const data = await response.json();
    assert.equal(response.status, 201, JSON.stringify(data));
    const root = path.resolve(process.env.PROJECTS_ROOT, dir, "files");
    assert.equal(path.resolve(data.project.rootPath), root);
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.writeFileSync(path.join(root, folder, "folder-probe.txt"), name);
    return root;
}

function watchFiles(page, base) {
    const reads = [], writes = [];
    page.on("request", request => {
        const url = new URL(request.url());
        if (url.origin !== base) return;
        const where = [url.searchParams.get("projectId"), url.searchParams.get("path"), url.searchParams.get("overwrite")];
        if (request.method() === "GET" && url.pathname === "/api/files") reads.push(where);
        if (request.method() === "PUT" && url.pathname === "/api/files/upload") writes.push(where);
    });
    return { reads, writes };
}

async function checkUnavailable(context, base, address, expectedStatus) {
    const page = await context.newPage();
    try {
        const { reads, writes } = watchFiles(page, base);
        const response = page.waitForResponse(result => new URL(result.url()).pathname === "/api/files");
        await page.goto(base + address, { waitUntil: "load" });
        assert.equal((await response).status(), expectedStatus);
        await page.waitForFunction(() => document.querySelector(".s-toast-error")?.textContent.includes("No other folder was opened."));
        assert.equal(await page.$(modal), null);
        const params = new URL(base + address).searchParams;
        assert.deepEqual(reads, [[params.get("project"), params.get("folder"), null]]);
        assert.deepEqual(writes, []);
        assert.equal(new URL(page.url()).searchParams.has("folder"), false);
    } finally { await page.close(); }
}

async function checkDelete(page, base, root, other, out) {
    const exactFile = path.join(root, folder, filename);
    const siblingFile = path.join(other, folder, filename);
    const menu = `[aria-label="More actions for ${filename}"]`;
    const warning = ".confirm-modal";
    let count = 0;
    page.on("request", request => {
        if (request.method() === "DELETE" && new URL(request.url()).pathname === "/api/files") count++;
    });
    const ask = async () => {
        await page.locator(menu).click();
        await page.locator(".entry-menu-action.delete").click();
        await page.waitForSelector(warning, { visible: true });
        const body = await page.$eval(warning, node => node.innerText);
        assert(body.includes(`Permanently delete file ${folder}/${filename} from project Logbook (${target})?`));
        assert(body.includes("Console deletion does not move files to Trash."));
    };
    const act = async label => {
        const button = await page.waitForFunction((selector, text) => {
            const item = [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === text);
            if (!item) return false;
            const r = item.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === item && item;
        }, {}, warning, label);
        try { await button.asElement().click(); }
        finally { await button.dispose(); }
    };
    const fixed = 1_000_000_000;
    fs.utimesSync(exactFile, fixed, fixed);
    const beforeListing = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/files");
    await page.locator(`${modal} .files-refresh`).click();
    assert.equal((await beforeListing).status(), 200);
    await ask();
    if (out) await page.screenshot({ path: path.join(out, "agent-os-exact-project-delete.png"), captureBeyondViewport: false });
    await act("Cancel");
    await page.waitForSelector(warning, { hidden: true });
    assert.equal(count, 0);
    assert.deepEqual(fs.readFileSync(exactFile), original);

    await ask();
    const identity = fs.statSync(exactFile, { bigint: true });
    const changed = Buffer.from("Revision2");
    assert.equal(changed.length, original.length);
    const staged = `${exactFile}.fixture-new`;
    fs.writeFileSync(staged, changed, { flag: "wx" });
    fs.utimesSync(staged, fixed, fixed);
    fs.renameSync(staged, exactFile);
    const current = fs.statSync(exactFile, { bigint: true });
    assert.equal(current.mtimeNs, identity.mtimeNs);
    assert.equal(current.size, identity.size);
    const waitDelete = () => page.waitForResponse(response => response.request().method() === "DELETE" && new URL(response.url()).pathname === "/api/files");
    const stale = waitDelete();
    await act("Permanently delete");
    const refused = await stale;
    assert.equal(refused.status(), 409);
    const rejected = new URL(refused.url());
    assert.equal(rejected.searchParams.get("projectId"), target);
    assert.equal(rejected.searchParams.get("path"), `${folder}/${filename}`);
    assert.equal(rejected.searchParams.get("expected_type"), "file");
    assert.equal(Number(rejected.searchParams.get("expected_mtime_ms")), Number(current.mtimeMs));
    const oldRevision = rejected.searchParams.get("expected_delete_revision");
    assert.match(oldRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(fs.readFileSync(exactFile), changed);
    assert.deepEqual(fs.readFileSync(siblingFile), preserved);
    await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes("This item changed since it was listed"), {}, modal);
    if (out) await page.screenshot({ path: path.join(out, "agent-os-exact-project-delete-stale.png"), captureBeyondViewport: false });

    const refresh = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/files");
    await page.locator(`${modal} .files-refresh`).click();
    assert.equal((await refresh).status(), 200);
    await ask();
    const approved = waitDelete();
    await act("Permanently delete");
    const completed = await approved;
    assert.equal(completed.status(), 200);
    const newRevision = new URL(completed.url()).searchParams.get("expected_delete_revision");
    assert.match(newRevision, /^[a-f0-9]{64}$/);
    assert.notEqual(newRevision, oldRevision);
    assert.equal(count, 2);
    assert.equal(fs.existsSync(exactFile), false);
    assert.deepEqual(fs.readFileSync(siblingFile), preserved);

    const history = await fetch(`${base}/api/logs?source=audit`, { headers: { authorization: `Bearer ${admin}` } });
    assert.equal(history.status, 200);
    const { entries } = await history.json();
    const deletes = entries.filter(entry => entry.details?.tool === "console_files_delete").sort((a, b) => a.id - b.id);
    assert.deepEqual(deletes.map(entry => [entry.project_id, entry.details?.outcome]), [[target, "failed"], [target, "done"]]);
    const upload = entries.find(entry => entry.details?.tool === "console_files_upload" && entry.details?.outcome === "done");
    assert.equal(upload?.project_id, target);
    assert(!JSON.stringify([...deletes, upload]).includes(filename));
    assert(!JSON.stringify(deletes).includes("Revision2"));
}

async function checkUpload(browser, base, root, other, scratch, out) {
    const context = await browser.createBrowserContext();
    try {
        const desktop = await context.newPage();
        await desktop.setViewport({ width: 1280, height: 900 });
        await desktop.goto(`${base}/desktop.html?token=${admin}`, { waitUntil: "load" });
        await desktop.locator('#os-projects .os-project-row:has([aria-label="Pin project Logbook"]) .os-project-open').click();
        const files = '[aria-label="Logbook workspace"] .os-project-files';
        await desktop.click(`${files} summary`);
        const select = name => desktop.locator(`${files} li button`).filter(`button => button.textContent === ${JSON.stringify(name)}`).click();
        await select("Planning & notes/");
        await select("café 東京/");
        const link = `${files} a:not([hidden])`;
        await desktop.waitForFunction((selector, href) => document.querySelector(selector)?.getAttribute("href") === href, {}, link, consoleLink(target, folder));
        const popup = browser.waitForTarget(item => item.browserContext() === context && item.type() === "page" && item.url().startsWith(`${base}/console?project=${target}`));
        await desktop.click(link);
        const consolePage = await (await popup).page();
        const { reads, writes } = watchFiles(consolePage, base);
        const errors = [];
        consolePage.on("pageerror", error => errors.push(error.message));
        consolePage.setDefaultTimeout(8000);
        await consolePage.setViewport({ width: 1280, height: 900 });
        await consolePage.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        await consolePage.waitForSelector(`${modal} .files-upload-button:not([disabled])`);
        assert.deepEqual(await consolePage.$$eval(`${modal} .files-crumb`, nodes => nodes.slice(-2).map(node => node.textContent)), folder.split("/"));
        assert.equal(new URL(consolePage.url()).searchParams.has("folder"), false);
        assert.ok(await desktop.$(link), "Files opens separately without losing the Desktop window");
        assert.deepEqual(writes, [], "The link alone creates no files.");
        const picked = path.join(scratch, filename);
        fs.writeFileSync(picked, original);
        // A File from the browser fixture; activate the same input change as
        // the OS picker, without requiring a system dialog in headless Chrome.
        const upload = async () => consolePage.$eval(`${modal} .files-upload-input`, (input, name, data) => {
            const files = new DataTransfer();
            files.items.add(new File([Uint8Array.from(data)], name, { type: "application/octet-stream" }));
            input.files = files.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        }, filename, [...fs.readFileSync(picked)]);
        const refreshed = consolePage.waitForResponse(result => {
            const url = new URL(result.url());
            return url.pathname === "/api/files" && url.searchParams.get("projectId") === target && url.searchParams.get("path") === folder;
        });
        await upload();
        try {
            await consolePage.waitForFunction(sel => document.querySelector(`${sel} .files-upload-status`)?.textContent === "Uploaded 1 of 1", { timeout: 5000 }, modal);
        } catch (error) {
            console.error(await consolePage.$eval(modal, node => node.innerText), writes, reads);
            throw error;
        }
        assert.equal((await refreshed).status(), 200);
        const exactFile = path.join(root, folder, filename);
        assert.deepEqual(fs.readFileSync(exactFile), original);
        assert.deepEqual(fs.readFileSync(path.join(other, folder, filename)), preserved);
        assert.equal(fs.existsSync(path.join(root, filename)), false);
        const exactPath = `${folder}/${filename}`;
        assert.deepEqual(writes, [[target, exactPath, null]]);
        assert.ok(reads.length >= 1 && reads.length <= 2);
        for (const read of reads) assert.deepEqual(read, [target, folder, null], "Only the exact folder is read.");
        if (out) {
            await consolePage.waitForFunction(sel => getComputedStyle(document.querySelector(sel)).opacity === "1", {}, modal);
            await consolePage.screenshot({ path: path.join(out, "agent-os-exact-folder-upload.png"), captureBeyondViewport: false });
        }

        fs.writeFileSync(picked, "Must not replace without confirmation");
        await upload();
        await consolePage.waitForSelector(".confirm-modal");
        const afterCancel = consolePage.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/files");
        await consolePage.locator(".confirm-modal button").filter(`button => button.textContent === "Cancel"`).click();
        assert.equal((await afterCancel).status(), 200);
        await consolePage.waitForSelector(`${modal} .files-upload-button:not([disabled])`);
        await consolePage.waitForFunction(sel => document.querySelector(`${sel} .files-upload-status`)?.textContent.includes("Uploaded 0 of 1"), {}, modal);
        assert.deepEqual(writes, Array(2).fill([target, exactPath, null]));
        assert.deepEqual(fs.readFileSync(exactFile), original);
        await upload();
        const warning = ".confirm-modal";
        await consolePage.waitForSelector(warning, { visible: true });
        assert.match(await consolePage.$eval(warning, node => node.innerText), new RegExp(`already exists in project ${target}`));
        const landed = path.join(root, folder, `${filename}.replacement`);
        const newest = Buffer.from("New entry on disk");
        fs.writeFileSync(landed, newest, { flag: "wx" });
        fs.renameSync(landed, exactFile);
        const staleUpload = consolePage.waitForResponse(response => {
            const url = new URL(response.url());
            return url.pathname === "/api/files/upload" && url.searchParams.get("overwrite") === "1";
        });
        if (out) await consolePage.screenshot({ path: path.join(out, "agent-os-exact-upload-replace.png"), captureBeyondViewport: false });
        const replace = await consolePage.waitForFunction(sel => [...document.querySelectorAll(`${sel} button`)].find(node => node.textContent === "Replace"), {}, warning);
        try { await replace.asElement().focus(); await consolePage.keyboard.press("Enter"); }
        finally { await replace.dispose(); }
        const refused = await staleUpload;
        assert.equal(refused.status(), 409);
        const reviewed = new URL(refused.url()).searchParams;
        assert.equal(reviewed.get("projectId"), target);
        assert.equal(reviewed.get("path"), exactPath);
        assert.match(reviewed.get("expected_upload_revision"), /^[a-f0-9]{64}$/);
        await consolePage.waitForFunction(sel => document.querySelector(`${sel} .files-error`)?.textContent.includes("destination changed"), {}, modal);
        if (out) await consolePage.screenshot({ path: path.join(out, "agent-os-exact-upload-stale.png"), captureBeyondViewport: false });
        assert.deepEqual(fs.readFileSync(exactFile), newest);
        assert.deepEqual(fs.readFileSync(path.join(other, folder, filename)), preserved);
        fs.writeFileSync(exactFile, original);
        await checkDelete(consolePage, base, root, other, out);
        await checkUnavailable(context, base, consoleLink(target, "deleted fixture folder"), 404);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]);
    const exe = findBrowser();
    assert.ok(puppeteer && exe, "Requires Chrome and the existing optional puppeteer-core peer.");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-folder-handoff-"));
    Object.assign(process.env, {
        AGENT_ENV_FILE: "none", PROJECTS_ROOT: path.join(scratch, "projects"), STRUCTURED_AI_ROOT: path.join(scratch, "system"),
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [target], permissions: ["project:read"] } })
    });
    let app, browser;
    try {
        app = await bootApp(admin);
        const root = await seed(app.base, target, "Logbook", "sample-0");
        const other = await seed(app.base, sibling, "Calendar", "sample-1");
        fs.writeFileSync(path.join(other, folder, filename), preserved);
        browser = await launch(puppeteer, exe);
        await checkUpload(browser, app.base, root, other, scratch, out);
        const context = await browser.createBrowserContext();
        try {
            const page = await context.newPage();
            await page.goto(`${app.base}/desktop.html?token=${limited}`, { waitUntil: "load" });
            await page.waitForSelector("#os-projects .os-project-open");
            await checkUnavailable(context, app.base, consoleLink(target, folder), 403);
        } finally { await context.close(); }
        console.log("Chrome: exact-folder handoff; byte-exact upload; sibling and root unchanged; cancel replacement; cancel, stale refusal, confirmed exact deletion and redacted audit; missing and scoped requests fail closed.");
    } finally {
        await browser?.close();
        await app?.close();
        fs.rmSync(scratch, { recursive: true, force: true });
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
