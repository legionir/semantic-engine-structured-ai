"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { waitFor } = require("../../test/helpers/wait-for");
const token = "project-shortcut-restart-master-fixture";
const password = "local-project-shortcut-owner-fixture";
const project = { id: "prj-project-shortcut-restart", name: "Project shortcut fixture", folder: "shortcut-fixture", createIfMissing: true, autoStart: false };
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const cli = path.resolve(__dirname, "../../bin/agent.js");

async function ownerProcess(root, run) {
    const reservation = net.createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const base = `http://127.0.0.1:${port}`;
    const workspace = path.join(root, "workspace");
    const env = { AGENT_ENV_FILE: "none", WORKSPACE_ROOT: workspace, HOME: root, AGENT_VERBOSE: "0",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: token,
        AGENT_CONSOLE_PASSWORD_REQUIRED: "true", AGENT_CONSOLE_PASSWORD: password, AGENT_OS_ENABLE_OWNER_DESKTOP: "1",
        STRUCTURED_AI_ROOT: path.join(root, "app"), STRUCTURED_AI_DATA_HOME: path.join(root, "data"), PROJECTS_ROOT: path.join(root, "projects") };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
    const child = spawn(process.execPath, [cli, "--serve", String(port), "--host", "127.0.0.1"], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { output = (output + part).slice(-1000); });
    const closed = once(child, "close");
    try {
        await waitFor(() => { assert.equal(child.exitCode, null, output); return output.includes(base); }, { label: "project shortcut owner server", timeoutMs: 10000 });
        await run(base);
    } finally {
        child.kill();
        const guard = setTimeout(() => child.kill("SIGKILL"), 5000);
        try {
            const [code, signal] = await closed;
            if (process.platform !== "win32") assert.ok(code === 0 || signal === "SIGTERM");
        } finally { clearTimeout(guard); }
    }
}

async function signIn(browser, base, action, width) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width, height: 820, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700 });
        await page.goto(`${base}/desktop.html`, { waitUntil: "load" });
        await page.waitForSelector("#consolePassword");
        await page.type("#consolePassword", password);
        await page.click("#consoleLoginButton");
        await page.waitForSelector("#os-owner-desktop:not([hidden])");
        await action(page);
    } finally { await context.close(); }
}

async function checkProjectPinRestart(browser, out) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os project shortcut café-"));
    fs.mkdirSync(path.join(root, "workspace"));
    const pinAction = `[aria-label="Pin project ${project.name}"]`;
    const dockPin = `[aria-label="Open pinned ${project.name}"]`;
    const activity = `${project.name} activity`;
    const activityPin = `[aria-label="Open pinned ${activity}"]`;
    const activityStalePin = `[aria-label="Open pinned Unavailable activity (${project.id})"]`;
    const pinnedTitles = page => page.$$eval("#os-pins button", buttons => buttons.map(button => button.textContent));
    const pinManager = async page => {
        if (!(await page.$eval("#os-pin-manager", node => node.open))) await page.click("#os-pin-manager summary");
    };
    const stalePin = `[aria-label="Open pinned Unavailable project (${project.id})"]`;
    const projectRoute = base => `${base}/api/projects/${project.id}`;
    const waitShortcut = (page, text) => page.waitForFunction(value => document.querySelector("#os-shortcut-status")?.textContent.includes(value), {}, text);
    try {
        await ownerProcess(root, async base => {
            const created = await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify(project) });
            assert.equal(created.status, 201, await created.text());
            await signIn(browser, base, async page => {
                await page.waitForSelector(pinAction);
                await page.focus(pinAction);
                await page.keyboard.press("Enter");
                await waitShortcut(page, `Pinned ${project.name}.`);
                assert.equal(await page.$(".os-window"), null, "pinning from the launcher does not open a window");
                await page.click(pinAction);
                await waitShortcut(page, "already pinned");
                assert.equal(await page.$$eval(dockPin, items => items.length), 1);
                await page.click("#os-pin-manager summary");
                await page.click(`[aria-label="Remove shortcut for ${project.name}"]`);
                assert.equal(await page.$(dockPin), null);
                assert.equal((await fetch(projectRoute(base), { headers: auth })).status, 200, "unpin leaves project intact");
                await page.click(pinAction);
                await page.waitForSelector(dockPin);
                await page.click(dockPin);
                await page.waitForSelector(".os-project-activity summary");
                await page.click(".os-project-activity summary");
                const pinActivity = `[aria-label="Pin ${activity}"]`;
                await page.focus(pinActivity);
                await page.keyboard.press("Enter");
                await waitShortcut(page, `Pinned ${activity}.`);
                assert.equal(await page.$$eval(".os-window", windows => windows.length), 1, "pinning does not open the resource");
                await page.click(`[aria-label="Close ${project.name}"]`);
                await pinManager(page);
                const earlier = `[aria-label="Move ${activity} earlier"]`;
                await page.focus(earlier);
                await page.keyboard.press("Enter");
                assert.deepEqual(await pinnedTitles(page), [activity, project.name]);
                assert.equal(await page.evaluate(id => Object.values(sessionStorage).join(" ").includes(id), project.id), false);
                await page.click("#os-owner-desktop summary");
                await page.click("#os-save-owner-layout");
                await page.waitForFunction(() => document.querySelector("#os-owner-layout-status")?.textContent === "Saved the current layout.");
                if (out) {
                    await page.$eval(dockPin, node => node.scrollIntoView({ block: "center" }));
                    await page.screenshot({ path: path.join(out, "agent-os-project-pin.png"), captureBeyondViewport: false });
                }
                await page.reload({ waitUntil: "load" });
                await page.waitForSelector("#os-owner-desktop:not([hidden])");
                assert.equal(await page.$(activityPin), null);
                await page.click("#os-owner-desktop summary");
                await page.click("#os-restore-owner-layout");
                await page.waitForSelector(activityPin);
                assert.deepEqual(await pinnedTitles(page), [activity, project.name]);
                if (out) {
                    await page.click(activityPin);
                    await page.waitForSelector(`[aria-label="Close ${activity}"]`);
                    await page.waitForFunction(() => document.querySelector(".os-window.is-active .os-project-activity [role='status']")?.textContent.includes("queued"));
                    await page.screenshot({ path: path.join(out, "agent-os-activity-shortcut.png"), captureBeyondViewport: false });
                }
            }, 1280);
        });
        await ownerProcess(root, async base => {
            await signIn(browser, base, async page => {
                assert.equal(await page.$(dockPin), null, "sign-in does not opt in to automatic restore");
                await page.click("#os-owner-desktop summary");
                await page.click("#os-restore-owner-layout");
                await page.waitForSelector(dockPin);
                assert.deepEqual(await pinnedTitles(page), [activity, project.name]);
                await page.click(activityPin);
                await page.waitForSelector(`[aria-label="Close ${activity}"]`);
                await page.waitForFunction(() => document.querySelector(".os-window.is-active .os-project-activity [role='status']")?.textContent.includes("queued"));
                assert.equal(await page.$eval(".os-window.is-active a", node => node.getAttribute("href")), `/projects/${project.id}?tab=events`);
                assert.equal(await page.$(`[aria-label="Close ${project.name}"]`), null);
                await page.click(`[aria-label="Close ${activity}"]`);
                await pinManager(page);
                await page.click(`[aria-label="Remove shortcut for ${activity}"]`);
                assert.equal(await page.$(activityPin), null);
                assert.equal((await fetch(`${projectRoute(base)}/desktop-summary`, { headers: auth })).status, 200);
                await page.click(dockPin);
                await page.waitForSelector(`[aria-label="Close ${project.name}"]`);
                assert.equal(await page.$eval(".os-window.is-active a", node => node.getAttribute("href")), `/console?project=${project.id}`);
                await page.click(`[aria-label="Close ${project.name}"]`);
                assert.equal((await fetch(projectRoute(base), { method: "DELETE", headers: auth })).status, 200);
                await page.click(pinAction);
                await waitShortcut(page, "Nothing was pinned.");
                assert.equal(await page.$(pinAction), null);
                assert.equal(await page.$$eval(dockPin, items => items.length), 1);
                await page.click(dockPin);
                await waitShortcut(page, "no longer available");
                assert.equal(await page.$(".os-window"), null);
                await page.click("#os-restore-owner-layout");
                await page.waitForSelector(stalePin);
                await page.waitForSelector(activityStalePin);
                await page.click(activityStalePin);
                await waitShortcut(page, "no longer available");
                assert.equal(await page.$(".os-window"), null);
                await page.click(stalePin);
                await waitShortcut(page, "no longer available");
                assert.equal(await page.$(".os-window"), null);
                await pinManager(page);
                await page.click(`[aria-label="Remove shortcut for Unavailable activity (${project.id})"]`);
                assert.equal(await page.$(activityStalePin), null);
                await page.click(`[aria-label="Remove shortcut for Unavailable project (${project.id})"]`);
                assert.equal(await page.$(stalePin), null);
            }, 360);
        });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

module.exports = { checkProjectPinRestart };
