"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { waitFor } = require("../../test/helpers/wait-for");

function terminalFixture() {
    const starts = [], adapters = [], writes = [], resizes = [], stops = [];
    const ptyModule = { spawn(_file, _args, { cwd }) {
        const index = starts.push(cwd) - 1;
        let output, exit;
        const fixture = { emit: text => output(text), exit: code => exit({ exitCode: code }) };
        adapters.push(fixture);
        return {
            onData(callback) { output = callback; },
            onExit(callback) { exit = callback; },
            resize(cols, rows) { resizes.push({ index, cols, rows }); },
            write(text) { writes.push({ index, text }); },
            kill() { stops.push(index); setImmediate(() => exit?.({ exitCode: 0, signal: 1 })); }
        };
    } };
    const spawnImpl = () => { throw new Error("The terminal fixture must not start an actual process."); };
    return { starts, writes, resizes, stops, adapters, options: { ptyModule, spawnImpl } };
}

const launcher = "#os-apps button[data-built-in='built-in:terminal']";
const workspace = ".os-terminal";
const select = `${workspace} select`;
const connected = `${workspace} .terminal-connection.connected`;
const tab = `${workspace} .terminal-tab-select`;
const newShell = `${workspace} .terminal-new`;
const focusOrRestore = "#os-taskbar button[data-window-title='Terminal']";
const stop = `${workspace} button[aria-label='Stop terminal 1']`;

async function pickProject(page, id) {
    await page.waitForSelector(`${select}:not(:disabled)`, { visible: true });
    await page.select(select, id);
    await page.waitForSelector(`${select}:not(:disabled)`, { visible: true });
}

async function textShows(page, text, root = workspace) {
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent.includes(expected), {}, `${root} .xterm-rows`, text);
}

async function checkTerminalWindow(browser, base, { token, limited, projects, roots, fixture, out }) {
    const headers = { authorization: `Bearer ${token}` };
    const sessions = async () => {
        const reply = await fetch(`${base}/api/terminal`, { headers });
        assert.equal(reply.status, 200);
        return (await reply.json()).sessions;
    };
    const count = async (id, n) => waitFor(async () => (await sessions()).find(s => s.id === id)?.attached === n,
        { label: `terminal attachment count ${n}`, timeoutMs: 5000 });
    const open = async (context, actor, width) => {
        const page = await context.newPage();
        await page.setViewport({ width: width || 1280, height: width ? 844 : 820,
            isMobile: Boolean(width), hasTouch: Boolean(width), deviceScaleFactor: 1 });
        await page.goto(`${base}/desktop.html?token=${actor}`, { waitUntil: "load" });
        await page.waitForSelector(launcher, { visible: true });
        await page.click(launcher);
        return page;
    };
    const context = await browser.createBrowserContext();
    const scoped = await browser.createBrowserContext();
    try {
        const denied = await open(scoped, limited);
        await denied.waitForSelector(`${workspace} .terminal-error`, { visible: true });
        assert.equal(await denied.$eval(newShell, button => button.disabled), true);
        assert.equal(await denied.$eval(`${select} option`, option => option.parentElement.parentElement.hidden), true);
        assert.deepEqual(fixture.starts, []);
        await denied.close();

        const page = await open(context, token);
        const requests = [];
        page.on("request", request => {
            const pathname = new URL(request.url()).pathname;
            if (pathname.startsWith("/api/terminal")) requests.push(`${request.method()} ${pathname}`);
        });
        await pickProject(page, projects[0]);
        await page.click(".os-window:has(.os-terminal) .os-pin-control");
        assert.ok(requests.every(entry => entry === "GET /api/terminal"), "choosing a project never starts or attaches");
        assert.deepEqual(fixture.starts, []);
        await page.click(newShell);
        await page.waitForSelector(connected);
        const [first] = await sessions();
        assert.equal(first.project_id, projects[0]);
        assert.equal(path.resolve(first.cwd), roots[0]);
        await count(first.id, 1);
        fixture.adapters[0].emit("Logbook live output\r\n");
        await textShows(page, "Logbook live output");
        await page.keyboard.type("ABC");
        await waitFor(() => fixture.writes.map(row => row.text).join("") === "ABC", { label: "fake process input" });
        assert.ok(fixture.writes.every(row => row.index === 0));
        if (out) await page.screenshot({ path: path.join(out, "agent-os-terminal.png"), fullPage: true });

        await page.click("button[aria-label='Minimize Terminal']");
        await count(first.id, 0);
        assert.equal((await sessions())[0].exited, null);
        fixture.adapters[0].emit("Logbook while hidden\r\n");
        await page.click(focusOrRestore);
        await page.waitForSelector(connected);
        await textShows(page, "Logbook while hidden");
        await count(first.id, 1);
        assert.equal(fixture.starts.length, 1);

        // A separate visible page can use another allowed session at the same time.
        const phone = await open(context, token, 360);
        await pickProject(phone, projects[1]);
        assert.equal((await phone.$$(tab)).length, 0, "the other project's session is not listed");
        await phone.click(newShell);
        await phone.waitForSelector(connected);
        assert.deepEqual(fixture.starts.map(cwd => path.resolve(cwd)), roots);
        const second = (await sessions()).find(s => s.project_id === projects[1]);
        await count(first.id, 1);
        await count(second.id, 1);
        assert.equal(await phone.$eval(newShell, button => button.disabled), true, "the existing installation-wide cap applies");
        const extra = await fetch(`${base}/api/terminal`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ projectId: projects[1] }) });
        assert.equal(extra.status, 409);
        await extra.body.cancel();
        assert.equal(fixture.starts.length, 2, "the cap is checked before the adapter");
        fixture.adapters[1].emit("Calendar live output\r\n");
        await textShows(phone, "Calendar live output");
        assert.doesNotMatch(await phone.$eval(`${workspace} .xterm-rows`, node => node.textContent), /Logbook/);
        const horizontal = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        assert.equal(horizontal, false);
        if (out) {
            const window = await phone.$(".os-window:has(.os-terminal)");
            await window.screenshot({ path: path.join(out, "agent-os-terminal-phone.png") });
        }

        await page.bringToFront();
        await page.click("button[aria-label='Close Terminal']");
        await count(first.id, 0);
        assert.deepEqual(fixture.stops, []);
        fixture.adapters[0].emit("Logbook after close\r\n");
        await page.click("#os-pins button[aria-label='Open pinned Terminal']");
        await pickProject(page, projects[0]);
        await page.waitForSelector(tab);
        await count(first.id, 0);
        await page.click(tab);
        await textShows(page, "Logbook after close");
        await count(first.id, 1);
        assert.equal(fixture.starts.length, 2);
        await page.click(stop);
        await waitFor(async () => (await sessions()).every(s => s.id !== first.id), { label: "stopped terminal removed" });
        assert.deepEqual(fixture.stops, [0]);
        await count(second.id, 1);

        // The existing Console modal attaches the same remaining session, then detaches on close.
        await page.goto(`${base}/console?project=${projects[1]}&open=terminal`, { waitUntil: "load" });
        await page.waitForSelector(".terminal-modal .terminal-connection.connected");
        await textShows(page, "Calendar live output", ".terminal-modal");
        await count(second.id, 2);
        assert.equal(fixture.starts.length, 2);
        await page.click(".terminal-modal .modal-close");
        await count(second.id, 1);
        assert.deepEqual(fixture.stops, [0]);

        await phone.bringToFront();
        fixture.adapters[1].exit(3);
        await phone.waitForSelector(`${workspace} .terminal-connection.exited`);
        // xterm wraps the notice to multiple short DOM rows on a phone.
        await textShows(phone, "process exited");
        assert.equal((await sessions()).find(s => s.id === second.id).exited.code, 3);
        await phone.click(stop);
        await waitFor(async () => (await sessions()).length === 0, { label: "exited terminal disposed" });
        assert.deepEqual(fixture.stops, [0], "removing an exited terminal does not kill it again");
    } finally {
        await scoped.close();
        await context.close();
    }
}

module.exports = { terminalFixture, checkTerminalWindow };
