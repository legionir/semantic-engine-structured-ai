"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

function terminalFixture() {
    const starts = [];
    const ptyModule = { spawn(_file, _args, { cwd }) {
        starts.push(cwd);
        let exit;
        return {
            onData() {}, onExit(callback) { exit = callback; }, resize() {},
            write() { throw new Error("Terminal handoff fixture must not send shell input."); },
            kill() { setImmediate(() => exit?.({ exitCode: 0, signal: 1 })); }
        };
    } };
    return { starts, options: { ptyModule } };
}

async function checkTerminalHandoff(browser, base, { token, projects, roots, fixture, out }) {
    // Seed a live fake terminal in the other project; the handoff must not attach it.
    const seeded = await fetch(`${base}/api/terminal`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ projectId: projects[0] }) });
    assert.equal(seeded.status, 201);
    const other = (await seeded.json()).session.id;
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        const posts = [], streams = [];
        page.on("request", request => {
            const pathname = new URL(request.url()).pathname;
            if (pathname === "/api/terminal" && request.method() === "POST") posts.push(JSON.parse(request.postData()));
            if (pathname.startsWith("/api/terminal/") && pathname.endsWith("/stream")) streams.push(pathname);
        });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const handoff = async () => {
            await page.waitForSelector("#os-apps button:nth-child(6)");
            await page.click("#os-apps button:nth-child(6)");
            await page.waitForSelector(".os-terminal-link select:not([hidden])");
            await page.select(".os-terminal-link select", projects[1]);
            assert.equal(posts.length, 0, "selecting a project on Desktop does not start a shell");
            if (out && fixture.starts.length === 1) await page.screenshot({ path: path.join(out, "agent-os-terminal.png"), fullPage: true });
            const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
            await page.click(".os-terminal-link a");
            await navigation;
            await page.waitForSelector(".terminal-modal .terminal-connection.connected");
            assert.equal(new URL(page.url()).searchParams.get("project"), projects[1]);
            assert.equal(path.resolve(await page.$eval(".terminal-modal .terminal-cwd", node => node.title)), roots[1]);
            assert.ok(streams.every(route => !route.includes(other)), "the other project was never attached");
        };
        await handoff();
        assert.deepEqual(posts.map(row => row.projectId), [projects[1]]);
        assert.deepEqual(fixture.starts.map(cwd => path.resolve(cwd)), roots);
        assert.equal(streams.length, 1);
        const exactStream = streams[0];
        posts.length = 0;
        streams.length = 0;
        await page.goto(`${base}/desktop.html`, { waitUntil: "load" });
        await handoff();
        assert.deepEqual(posts, []);
        assert.deepEqual(streams, [exactStream]);
        assert.equal(fixture.starts.length, 2);
    } finally { await context.close(); }
}

module.exports = { terminalFixture, checkTerminalHandoff };
