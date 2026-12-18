"use strict";

// First-party Desktop window over existing Project File Storage only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");

const admin = "test-file-manager-admin-token";
const limited = "test-file-manager-scoped-token";
const target = "prj-file-logbook";
const sibling = "prj-file-calendar";
const folder = "Planning café 東京";
const name = "Agenda.txt";
const fixtureText = "Thursday planning\n- Review the draft\n- Send the meeting agenda";
const siblingText = "Calendar archive; different fixture";
const appSelector = '[data-built-in="built-in:files"]';
const picker = '[aria-label="File Manager project"]';
const files = '[aria-label="Project files"]';

async function seed(base, { id, name: title, dir, contents }) {
    const response = await fetch(`${base}/api/projects`, { method: "POST", headers: {
        authorization: `Bearer ${admin}`, "content-type": "application/json"
    }, body: JSON.stringify({ id, name: title, folder: dir, createIfMissing: true, autoStart: false }) });
    assert.equal(response.status, 201, await response.text());
    const nested = path.resolve(process.env.PROJECTS_ROOT, dir, "files", folder);
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, name), contents);
}

function observe(page) {
    const requests = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
        const url = new URL(request.url());
        if (!/^\/api\/files(?:\/|$)/.test(url.pathname)) return;
        requests.push([request.method(), url.pathname, Object.fromEntries(url.searchParams)]);
    });
    return { requests, errors };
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

async function checkAdmin(browser, base, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 1220, height: 840 });
        const { requests, errors } = observe(page);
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
            await page.$eval(`${files} pre`, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-project.png") });
        }
        await page.select(picker, sibling);
        await chooseEntry(page, `${folder}/`);
        await chooseEntry(page, name);
        await page.waitForFunction((selector, text) => document.querySelector(`${selector} pre`)?.textContent === text, {}, files, siblingText);
        assert.deepEqual(requests, [target, sibling].flatMap(projectId => [
            ["GET", "/api/files", { projectId, path: "." }],
            ["GET", "/api/files", { projectId, path: folder }],
            ["GET", "/api/files/content", { projectId, path: `${folder}/${name}`, encoding: "utf8-strict" }]
        ]));
        await page.locator('.os-window .os-pin-control').click();
        await page.reload({ waitUntil: "load" });
        await page.locator('[aria-label="Open pinned File Manager"]').click();
        await page.waitForSelector(`${picker}:not(:disabled)`);
        assert.equal(await page.$eval(picker, select => select.value), "");
        assert.equal(await page.$(files), null);
        assert.equal(requests.length, 6);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

async function checkScoped(browser, base, out) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 390, height: 830 });
        const { requests, errors } = observe(page);
        await openWindow(page, base, limited);
        assert.deepEqual(await page.$eval(picker, select => Array.from(select.options, item => item.value)), ["", target]);
        const denied = page.waitForResponse(item => new URL(item.url()).pathname === "/api/files");
        await page.select(picker, target);
        assert.equal((await denied).status(), 403);
        await page.waitForFunction(sel => document.querySelector(`${sel} > [role=status]`)?.textContent.includes("File access requires Console admin"), {}, files);
        assert.equal(await page.$(`${files} li`), null);
        assert.equal(await page.$(`${files} a:not([hidden])`), null);
        assert.deepEqual(requests, [["GET", "/api/files", { projectId: target, path: "." }]]);
        if (out) {
            await page.$eval('.os-file-manager', node => node.scrollIntoView({ block: "center", behavior: "instant" }));
            await page.screenshot({ path: path.join(out, "agent-os-file-manager-scoped-phone.png") });
        }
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
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [target], permissions: ["project:read"] } })
    });
    let app, browser;
    try {
        app = await bootApp(admin);
        await seed(app.base, { id: target, name: "Logbook", dir: "one", contents: fixtureText });
        await seed(app.base, { id: sibling, name: "Calendar", dir: "two", contents: siblingText });
        browser = await launch(puppeteer, exe);
        await checkAdmin(browser, app.base, out);
        await checkScoped(browser, app.base, out);
        console.log("Chrome verified the File Manager launcher and pin, exact requested project and folder, exact previews, no automatic selection, and scoped refusal.");
    } finally {
        try { await browser?.close(); } finally {
            try { await app?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
        }
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
