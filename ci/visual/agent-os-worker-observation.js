"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { waitFor } = require("../../test/helpers/wait-for");
const queue = require("../../agent/os/TaskStore");
const manifest = require("../../docs/agent-os/example-card.json");

const admin = "fixture-admin-worker-observation-only";
const scoped = "fixture-project-worker-observation-only";
const ui = ".os-window.is-active .os-validation";
const observation = `${ui} .os-worker-observation`;

async function view(page, base, token) {
    await page.setViewport({ width: 1280, height: 840, deviceScaleFactor: 1 });
    await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
    await page.waitForFunction(() => {
        const system = [...document.querySelectorAll("#os-apps button")].find(button => button.textContent === "System");
        if (!system) return false;
        system.click();
        return true;
    });
    await page.click(`${ui} summary`);
}

async function phrase(page, selector, text) {
    await page.waitForFunction((sel, value) => document.querySelector(sel)?.textContent.includes(value), {}, selector, text);
}

async function main([output]) {
    assert.equal(process.platform, "linux", "This daemon screenshot fixture observes real Linux process cleanup.");
    const puppeteer = loadModule(["puppeteer-core"]), executable = findBrowser();
    assert.ok(puppeteer && executable);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-worker-visual-"));
    const file = path.join(root, "worker-observation.json");
    let app, browser, daemon, exited;
    try {
        process.env.AGENT_OS_DECLARATIVE_CATALOG = root;
        process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-fixture"], permissions: ["project:read"] } });
        app = await bootApp(admin);
        browser = await launch(puppeteer, executable);
        const adminContext = await browser.createBrowserContext();
        const page = await adminContext.newPage();
        const requests = [], errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("request", req => { if (new URL(req.url()).pathname === "/api/agent-os/v1/validation-status") requests.push(req.method()); });
        await view(page, app.base, admin);
        await phrase(page, observation, "No standalone Worker queue check");
        assert.deepEqual(requests, ["GET"]);
        for (const id of ["fixture.worker-slot-a", "fixture.worker-slot-b"]) queue.enqueue(root, { ...manifest, id });
        daemon = spawn(process.execPath, [path.resolve(__dirname, "../../bin/agent-os-catalog.js"), root, "worker"],
            { env: { ...process.env, AGENT_ENV_FILE: "none", AGENT_OS_VALIDATOR_MAX_PARALLEL: "2" }, stdio: "ignore" });
        exited = once(daemon, "exit");
        await waitFor(() => fs.existsSync(file), { label: "real two-slot daemon observation", timeoutMs: 8000 });
        assert.deepEqual(requests, ["GET"], "the browser does not poll or fetch when a file is written");
        await page.click(`${ui} button`);
        await phrase(page, observation, "does not prove the Worker is still running");
        assert.match(await page.$eval(observation, node => node.textContent), /^Recent standalone Worker queue check/);
        await phrase(page, observation, "one daemon used 2 of 2 slots");
        if (output) {
            await page.click('[aria-label="Maximize System"]');
            await page.$eval(ui, node => node.scrollIntoView({ block: "nearest" }));
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await page.screenshot({ path: output });
        }
        daemon.kill("SIGTERM");
        assert.deepEqual(await exited, [0, null]);
        await page.click(`${ui} button`);
        await phrase(page, observation, "does not prove the Worker is still running");
        await phrase(page, observation, "one daemon used 2 of 2 slots");
        fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, lastCheckedAt: Date.now() - 60_000, slots: { configured: 2, inUse: 2, peakObserved: 2 } }));
        await page.click(`${ui} button`);
        await phrase(page, observation, "Stale standalone Worker queue check");
        await phrase(page, observation, "one daemon used 2 of 2 slots");
        fs.writeFileSync(file, "malformed observation fixture");
        await page.click(`${ui} button`);
        await phrase(page, observation, "queue check is unavailable");
        assert.deepEqual(requests, ["GET", "GET", "GET", "GET", "GET"]);
        assert.deepEqual(errors, []);
        await adminContext.close();

        const other = await browser.createBrowserContext();
        const limited = await other.newPage();
        await view(limited, app.base, scoped);
        await phrase(limited, `${ui} [role=status]`, "require an admin console session");
        assert.equal(await limited.$(`${observation}:not([hidden])`), null);
        await other.close();
        console.log("PASS: Chrome shows recent, stale, absent and unreadable daemon checks only after the existing admin request. No polling or liveness claim.");
    } finally {
        if (daemon && daemon.exitCode === null && daemon.signalCode === null) { daemon.kill("SIGKILL"); await exited; }
        if (browser) await browser.close();
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error.stack); process.exitCode = 1; });
