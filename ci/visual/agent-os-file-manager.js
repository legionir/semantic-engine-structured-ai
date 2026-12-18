"use strict";

// First-party Desktop window over existing Project File Storage only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { waitFor } = require("../../test/helpers/wait-for");

const admin = "test-file-manager-admin-token";
const limited = "test-file-manager-scoped-token";
const target = "prj-file-logbook";
const sibling = "prj-file-calendar";
const folder = "Planning café 東京";
const name = "Agenda.txt";
const fixtureText = "Thursday planning\n- Review the draft\n- Send the meeting agenda";
const siblingText = "Calendar archive; different fixture";
const noteText = "Saved Notes fixture café 東京\nRead-only from File Manager.";
const appSelector = '[data-built-in="built-in:files"]';
const picker = '[aria-label="File Manager project"]';
const files = '[aria-label="Project files"]';
const notesStorage = ".os-file-manager-app-data";
const copyPane = `${files} .os-file-download`;
const prepareCopy = `${copyPane} > button:not([hidden])`;
const saveCopy = `${copyPane} a[download]:not([hidden])`;

async function seed(base, { id, name: title, dir, contents }) {
    const response = await fetch(`${base}/api/projects`, { method: "POST", headers: {
        authorization: `Bearer ${admin}`, "content-type": "application/json"
    }, body: JSON.stringify({ id, name: title, folder: dir, createIfMissing: true, autoStart: false }) });
    assert.equal(response.status, 201, await response.text());
    const nested = path.resolve(process.env.PROJECTS_ROOT, dir, "files", folder);
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, name), contents);
}

function replaceFixture(file, content) {
    const stage = `${file}.replacement`;
    fs.writeFileSync(stage, content, { flag: "wx" });
    fs.renameSync(stage, file);
}

function observe(page) {
    const requests = [], noteRequests = [], errors = [], copyChecksums = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
        const url = new URL(request.url());
        if (url.pathname === "/api/agent-os/v1/notes") noteRequests.push([request.method(), url.search]);
        if (!/^\/api\/files(?:\/|$)/.test(url.pathname)) return;
        requests.push([request.method(), url.pathname, Object.fromEntries(url.searchParams)]);
        if (url.pathname === "/api/files/download") copyChecksums.push(request.headers()["x-agent-os-preview-sha256"]);
    });
    return { requests, noteRequests, errors, copyChecksums };
}

function chooseEntry(page, label) {
    return page.locator(`${files} li button`).filter(`button => button.textContent === ${JSON.stringify(label)}`).click();
}

async function openWindow(page, base, token) {
    await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
    await page.locator(appSelector).click();
    await page.waitForSelector(`${picker}:not(:disabled)`);
    assert.equal(await page.$eval(picker, select => select.value), "");
    assert.equal(await page.$(files), null);
}

async function checkAppStorage(page, noteRequests, out, downloadDir) {
    const read = `${notesStorage} > button`;
    const summary = `${notesStorage} > summary`;
    const preview = `${notesStorage} section`;
    assert.deepEqual(noteRequests, []);
    await page.click(summary);
    assert.deepEqual(noteRequests, []);
    await page.locator(read).click();
    await page.waitForFunction((selector, text) => document.querySelector(`${selector} pre`)?.textContent === text, {}, preview, noteText);
    assert.deepEqual(noteRequests, [["GET", ""]]);
    const copy = `${preview} a[download="Notes.txt"]`;
    const blob = await page.$eval(copy, a => a.href);
    assert.match(blob, /^blob:/);
    if (out) {
        await page.$eval(preview, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.screenshot({ path: path.join(out, "agent-os-file-manager-app-storage.png") });
    }
    await page.click(copy);
    const saved = path.join(downloadDir, "Notes.txt");
    await waitFor(() => fs.existsSync(saved), { timeoutMs: 2500, label: "the private fixture download" });
    assert.deepEqual(fs.readFileSync(saved), Buffer.from(noteText));
    await page.click(summary);
    await page.waitForFunction(sel => !document.querySelector(`${sel} section pre`).textContent, {}, notesStorage);
    assert.equal(await page.evaluate(url => fetch(url).then(() => true, () => false), blob), false, "closing revokes the previously prepared copy");
    assert.deepEqual(noteRequests, [["GET", ""]]);
    await page.click(summary);
    await page.locator(read).click();
    await page.locator(`${preview} button`).click();
    await page.waitForFunction(text => document.querySelector(".os-notes textarea")?.value === text, {}, noteText);
    assert.deepEqual(noteRequests, [["GET", ""], ["GET", ""], ["GET", ""]]);
}

async function checkAdmin(browser, base, out, downloadDir) {
    const context = await browser.createBrowserContext({ downloadBehavior: { policy: "allow", downloadPath: downloadDir } });
    try {
        const page = await context.newPage();
        await page.evaluateOnNewDocument(() => {
            const revoke = URL.revokeObjectURL;
            window.revokedFileCopies = [];
            URL.revokeObjectURL = href => {
                window.revokedFileCopies.push(href);
                return revoke.call(URL, href);
            };
        });
        await page.setViewport({ width: 1220, height: 840 });
        const { requests, noteRequests, errors, copyChecksums } = observe(page);
        await openWindow(page, base, admin);
        assert.deepEqual(requests, []);
        await page.select(picker, target);
        await chooseEntry(page, `${folder}/`);
        await chooseEntry(page, name);
        await page.waitForFunction((selector, text) => document.querySelector(`${selector} pre`)?.textContent === text, {}, files, fixtureText);
        const expected = `/console?${new URLSearchParams({ project: target, open: "project-folder", folder })}`;
        const link = await page.$eval(`${files} > a`, node => ({ href: node.getAttribute("href"), target: node.target, rel: node.rel }));
        assert.deepEqual(link, { href: expected, target: "_blank", rel: "noopener" });
        if (out) {
            await page.$eval(`${files}`, node => { node.closest(".os-pane").scrollTop = 0; });
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-project.png") });
        }
        if (out) await page.locator('[aria-label="Maximize File Manager"]').click();
        const replacement = fixtureText.replace("Thursday", "Saturday");
        assert.equal(Buffer.byteLength(replacement), Buffer.byteLength(fixtureText));
        const disk = path.join(process.env.PROJECTS_ROOT, "one", "files", folder, name);
        replaceFixture(disk, replacement);
        const stale = page.waitForResponse(response => new URL(response.url()).pathname === "/api/files/download");
        await page.locator(prepareCopy).click();
        assert.equal((await stale).status(), 409);
        await page.waitForFunction(sel => document.querySelector(`${sel} [role=status]`)?.textContent.includes("listed file changed"), {}, copyPane);
        assert.equal(await page.$(saveCopy), null);
        if (out) {
            await page.$eval(copyPane, node => { node.closest(".os-pane").scrollTop = 0; });
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-stale-copy.png") });
        }
        await page.locator(prepareCopy).click();
        await chooseEntry(page, name);
        await page.waitForFunction((selector, text) => document.querySelector(`${selector} pre`)?.textContent === text, {}, files, replacement);
        const accepted = page.waitForResponse(response => new URL(response.url()).pathname === "/api/files/download");
        await page.locator(prepareCopy).click();
        assert.equal((await accepted).status(), 200);
        await page.waitForSelector(saveCopy);
        const preparedBlob = await page.$eval(saveCopy, anchor => anchor.href);
        assert.match(preparedBlob, /^blob:/);
        if (out) {
            await page.$eval(copyPane, node => { node.closest(".os-pane").scrollTop = 0; });
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-reviewed-copy.png") });
        }
        await page.click(saveCopy);
        const savedFile = path.join(downloadDir, name);
        await waitFor(() => fs.existsSync(savedFile) && fs.statSync(savedFile).size === Buffer.byteLength(replacement),
            { timeoutMs: 3000, label: "the exact reviewed browser download" });
        assert.deepEqual(fs.readFileSync(savedFile), Buffer.from(replacement));
        await page.select(picker, sibling);
        await chooseEntry(page, `${folder}/`);
        await chooseEntry(page, name);
        await page.waitForFunction((selector, text) => document.querySelector(`${selector} pre`)?.textContent === text, {}, files, siblingText);
        assert.equal(await page.$(saveCopy), null);
        assert.ok(await page.evaluate(url => window.revokedFileCopies.includes(url), preparedBlob), "switching exact projects revokes the old copy link");
        const list = (projectId, path) => ["GET", "/api/files", { projectId, path, view: "desktop-listed" }];
        const content = request => {
            if (request[1] !== "/api/files/content") return request;
            const [method, route, { expected_revision, ...query }] = request;
            assert.match(expected_revision, /^[a-f0-9]{64}$/);
            return [method, route, query];
        };
        const expectedContent = projectId => ["GET", "/api/files/content", { projectId, path: `${folder}/${name}`, encoding: "utf8-strict" }];
        const reads = requests.filter(([, route]) => route !== "/api/files/download").map(content);
        assert.deepEqual(reads, [list(target, "."), list(target, folder), expectedContent(target), list(target, folder), expectedContent(target),
            list(sibling, "."), list(sibling, folder), expectedContent(sibling)]);
        const copies = requests.filter(([, route]) => route === "/api/files/download");
        assert.equal(copies.length, 2);
        for (const [method, route, fields] of copies) {
            assert.match(fields.expected_revision, /^[a-f0-9]{64}$/);
            assert.deepEqual([method, route, fields], ["GET", "/api/files/download", { projectId: target, path: `${folder}/${name}`, expected_revision: fields.expected_revision }]);
        }
        assert.notEqual(copies[0][2].expected_revision, copies[1][2].expected_revision);
        assert.deepEqual(copyChecksums, [fixtureText, replacement].map(text => createHash("sha256").update(text).digest("hex")));
        await page.locator('.os-window .os-pin-control').click();
        await page.reload({ waitUntil: "load" });
        await page.locator('[aria-label="Open pinned File Manager"]').click();
        await page.waitForSelector(`${picker}:not(:disabled)`);
        assert.equal(await page.$eval(picker, select => select.value), "");
        assert.equal(await page.$(files), null);
        assert.equal(requests.length, 10);
        await checkAppStorage(page, noteRequests, out, downloadDir);
        assert.equal(requests.length, 10);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

async function checkChangedPreview(browser, base, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1220, height: 840 });
        await openWindow(page, base, admin);
        const imageName = "listed fixture.png";
        const image = path.join(process.env.PROJECTS_ROOT, "one", "files", folder, imageName);
        fs.writeFileSync(image, "metadata fixture A");
        await page.select(picker, target);
        await chooseEntry(page, `${folder}/`);
        await page.waitForSelector(`${files} li button`);
        const file = path.join(process.env.PROJECTS_ROOT, "one", "files", folder, name);
        const before = fs.readFileSync(file, "utf8");
        const after = before.replace("Saturday", "Thursday");
        assert.notEqual(after, before);
        assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
        replaceFixture(file, after);
        const rejected = page.waitForResponse(response => new URL(response.url()).pathname === "/api/files/content");
        await chooseEntry(page, name);
        assert.equal((await rejected).status(), 409);
        await page.waitForFunction(sel => document.querySelector(`${sel} .os-file-content`)?.textContent.includes("preview is no longer current"), {}, files);
        assert.equal(await page.$(`${files} pre`), null);
        assert.equal(await page.$(saveCopy), null);
        assert.equal(await page.$(`${files} a[href*="project-text"]`), null);
        if (out) {
            await page.locator('[aria-label="Maximize File Manager"]').click();
            await page.$eval(files, node => { node.closest(".os-pane").scrollTop = 0; });
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-stale-preview.png") });
        }
        await page.locator(prepareCopy).click();
        await chooseEntry(page, name);
        await page.waitForFunction((sel, text) => document.querySelector(`${sel} pre`)?.textContent === text, {}, files, after);
        replaceFixture(image, "metadata fixture B");
        const mediaRefused = page.waitForResponse(response => new URL(response.url()).pathname === "/api/files/download", { timeout: 5000 });
        const imageButton = await page.waitForFunction((sel, text) => [...document.querySelectorAll(`${sel} li button`)].find(button => button.textContent === text), {}, files, imageName);
        try {
            await imageButton.asElement().focus();
            await page.keyboard.press("Enter");
        } finally { await imageButton.dispose(); }
        assert.equal((await mediaRefused).status(), 409);
        await page.waitForFunction(sel => document.querySelector(`${sel} .os-file-content`)?.textContent.includes("preview is no longer current"), {}, files);
        assert.equal(await page.$(`${files} .os-image-well img`), null);
        assert.equal(await page.$(saveCopy), null);
    } finally { await context.close(); }
}

async function checkScoped(browser, base, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 390, height: 830 });
        const { requests, noteRequests, errors } = observe(page);
        await openWindow(page, base, limited);
        assert.deepEqual(await page.$eval(picker, select => Array.from(select.options, item => item.value)), ["", target]);
        const denied = page.waitForResponse(item => new URL(item.url()).pathname === "/api/files");
        await page.select(picker, target);
        assert.equal((await denied).status(), 403);
        await page.waitForFunction(sel => document.querySelector(`${sel} > [role=status]`)?.textContent.includes("File access requires Console admin"), {}, files);
        assert.equal(await page.$(`${files} li`), null);
        assert.equal(await page.$(`${files} a:not([hidden])`), null);
        assert.deepEqual(requests, [["GET", "/api/files", { projectId: target, path: ".", view: "desktop-listed" }]]);
        if (out) {
            await page.$eval('.os-file-manager', node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-scoped-phone.png") });
        }
        assert.deepEqual(noteRequests, []);
        await page.click(`${notesStorage} > summary`);
        const refusedNote = page.waitForResponse(item => new URL(item.url()).pathname === "/api/agent-os/v1/notes");
        await page.locator(`${notesStorage} > button`).click();
        assert.equal((await refusedNote).status(), 403);
        await page.waitForFunction(sel => document.querySelector(`${sel} > [role=status]`)?.textContent.includes("cannot read Notes"), {}, notesStorage);
        assert.equal(await page.$(`${notesStorage} a[href]`), null);
        assert.deepEqual(noteRequests, [["GET", ""]]);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]);
    const exe = findBrowser();
    assert(puppeteer && exe, "Requires Chrome and the optional puppeteer-core peer.");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-file-manager-"));
    Object.assign(process.env, {
        AGENT_ENV_FILE: "none", PROJECTS_ROOT: path.join(scratch, "projects"), STRUCTURED_AI_ROOT: path.join(scratch, "system"),
        AGENT_OS_DECLARATIVE_CATALOG: path.join(scratch, "catalog"), AGENT_OS_ENABLE_NOTES: "1",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [target], permissions: ["project:read"] } })
    });
    let app, browser;
    try {
        fs.mkdirSync(process.env.AGENT_OS_DECLARATIVE_CATALOG, { mode: 0o700 });
        const downloadDir = fs.mkdtempSync(path.join(scratch, "downloads-"));
        app = await bootApp(admin);
        const stored = await fetch(`${app.base}/api/agent-os/v1/notes`, { method: "PUT", headers: {
            authorization: `Bearer ${admin}`, "content-type": "application/json"
        }, body: JSON.stringify({ revision: 0, text: noteText }) });
        assert.equal(stored.status, 200, await stored.text());
        await seed(app.base, { id: target, name: "Logbook", dir: "one", contents: fixtureText });
        await seed(app.base, { id: sibling, name: "Calendar", dir: "two", contents: siblingText });
        browser = await launch(puppeteer, exe);
        await checkAdmin(browser, app.base, out, downloadDir);
        await checkChangedPreview(browser, app.base, out);
        await checkScoped(browser, app.base, out);
        console.log("Chrome verified the File Manager launcher and pin, exact requested project and folder, exact previews, same-size stale preview and copy refusal, same-folder refresh, exact prepared bytes, project-switch revocation, no automatic selection, and scoped refusal. App Storage reads only the fixed authorized Notes document on demand, downloads exact bytes, and clears on close.");
    } finally {
        try { await browser?.close(); } finally {
            try { await app?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
        }
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
