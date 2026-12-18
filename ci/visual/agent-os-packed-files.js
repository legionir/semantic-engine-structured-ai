"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { checkFileList } = require("./agent-os-file-list");

async function main([runtime, ...extra]) {
    assert.ok(runtime && !extra.length, "Use one audited extracted private-package path.");
    const distribution = fs.realpathSync(runtime);
    assert.notEqual(distribution, fs.realpathSync(path.join(__dirname, "../..")), "Do not substitute the checkout for the distribution.");
    const exec = findBrowser(), puppeteer = loadModule(["puppeteer-core"]);
    assert.ok(exec && puppeteer, "The requested browser gate needs local Chrome and puppeteer-core.");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-packed-file-browser-"));
    const token = "fixture-packed-file-browser-admin", limited = "fixture-packed-file-browser-reader", id = "prj-packed-file-browser";
    const out = process.env.AGENT_OS_PACKED_BROWSER_SHOTS;
    if (out) assert.deepEqual(fs.readdirSync(out), [], "Choose an existing empty screenshot directory.");
    let app, browser;
    try {
        Object.assign(process.env, { AGENT_ENV_FILE: "none", PROJECTS_ROOT: path.join(scratch, "projects"),
            STRUCTURED_AI_ROOT: path.join(scratch, "core"), CONSOLE_FILE_LIST_MAX: "130", CONSOLE_FILE_MANAGER_ENABLED: "1",
            AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [id], permissions: ["project:read"] } }) });
        app = await bootApp(token, { distribution });
        const response = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ id, name: "Logbook", folder: "sample-0", createIfMissing: true, autoStart: false }) });
        const payload = await response.json();
        assert.equal(response.status, 201, JSON.stringify(payload));
        assert.equal(path.resolve(payload.project.rootPath), path.resolve(process.env.PROJECTS_ROOT, "sample-0", "files"));
        browser = await launch(puppeteer, exec);
        await checkFileList(browser, app.base, { token, limited, id, out });
        console.log("PASS: real Chrome exercised the File Manager against the audited private distribution.");
    } finally {
        try { await browser?.close(); } finally { try { await app?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); } }
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
