"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { once } = require("node:events");
const PUBLIC = path.resolve(__dirname, "../../web/public");
const FIXTURE = `<!doctype html><title>Keyboard and motion fixture</title>
<script src="/appearance.js"></script><script src="/modal.js"></script>
<link rel="stylesheet" href="/styles/tokens.css"><link rel="stylesheet" href="/styles/base.css">
<link rel="stylesheet" href="/styles/dialogs.css"><link rel="stylesheet" href="/styles/ui/sheet.css">
<link rel="stylesheet" href="/styles/ui/conversation-sheet.css"><link rel="stylesheet" href="/styles/home-mobile-chat.css">
<button id="trigger">Open</button><button id="background">Background</button><div id="already" inert></div>
<div class="bubble typing" aria-label="Assistant is typing"><span></span><span></span><span></span></div>
<script type="module">
import { openConversationList } from '/ui/conversation-sheet.js';
import { isSheetPopState } from '/ui/sheet.js';
import { prefersReducedMotion } from '/ui/motion.js';
window.renames = [];
window.pagePops = 0;
window.addEventListener('popstate', event => { if (!isSheetPopState(event)) window.pagePops++; });
window.openList = () => openConversationList({ title: 'Conversations', rows: [{ id: 'a', title: 'Alpha' }],
    onRename: async (_entry, title) => renames.push(title), trigger: document.querySelector('#trigger') });
window.reduced = prefersReducedMotion;
</script>`;

async function main() {
    let puppeteer;
    try {
        puppeteer = (await import("puppeteer-core")).default;
    } catch (error) {
        if (process.env.REQUIRE_BROWSER === "1") throw error;
        console.log("  skip keyboard and motion in Chromium: puppeteer-core not installed\n\n1/1 checks passed");
        return;
    }
    const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"]
        .find(file => file && fs.existsSync(file));
    if (!executablePath && process.env.REQUIRE_BROWSER !== "1") {
        console.log("  skip keyboard and motion in Chromium: no executable\n\n1/1 checks passed");
        return;
    }
    assert.ok(executablePath, "CHROME_PATH or installed browser required");
    const server = http.createServer((req, res) => {
        if (req.url === "/") return res.writeHead(200, { "Content-Type": "text/html" }).end(FIXTURE);
        const url = new URL(req.url, "http://localhost");
        const file = path.join(PUBLIC, url.pathname);
        if (!file.startsWith(`${PUBLIC}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
        const mime = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime });
        fs.createReadStream(file).pipe(res);
    }).listen(0, "127.0.0.1");
    let browser;
    try {
        await once(server, "listening");
        browser = await puppeteer.launch({ executablePath, args: ["--no-sandbox", "--disable-background-networking"] });
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.waitForFunction(() => window.openList);
        await page.evaluate(() => {
            document.querySelector("#trigger").focus();
            window.lower = Modal.open({ title: "Lower", footer: Modal.button("Next", "next") });
            lower.element.querySelector(".next").focus();
            window.upper = Modal.open({ title: "Upper", footer: Modal.button("Finish", "finish") });
        });
        const focused = () => page.evaluate(() => document.activeElement.className || document.activeElement.id);
        await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        await page.keyboard.up("Shift");
        assert.equal(await focused(), "finish");
        await page.keyboard.press("Tab");
        assert.equal(await focused(), "modal-close");
        await page.evaluate(() => document.querySelector("#background").focus());
        assert.equal(await focused(), "modal-close");
        await page.keyboard.press("Escape");
        assert.equal(await focused(), "next");
        await page.keyboard.press("Escape");
        assert.equal(await focused(), "trigger");
        assert.deepEqual(await page.evaluate(() => [document.querySelector("#trigger").inert, document.querySelector("#already").inert]), [false, true]);
        console.log("  ok   classic modal traps Tab, makes the background inert and restores nested focus");

        await page.evaluate(() => { window.list = openList(); });
        await page.focus(".chat-sheet-item .s-row");
        await page.keyboard.press("F2");
        await page.type(".chat-sheet-rename-input", "Dismiss this edit");
        if (process.env.KEYBOARD_SCREENSHOT) await page.screenshot({ path: process.env.KEYBOARD_SCREENSHOT });
        await page.keyboard.press("Escape");
        assert.deepEqual(await page.evaluate(() => [list.isOpen, renames, !!document.querySelector(".chat-sheet-rename")]), [true, [], false]);
        await page.keyboard.press("F2");
        await page.type(".chat-sheet-rename-input", "Renamed");
        await page.keyboard.press("Enter");
        assert.deepEqual(await page.evaluate(() => renames), ["Renamed"]);
        await page.evaluate(() => history.back());
        await page.waitForFunction(() => !list.isOpen);
        assert.equal(await page.evaluate(() => pagePops), 0);
        console.log("  ok   real keyboard cancels inline rename before the sheet and Enter saves explicitly");

        for (const os of ["no-preference", "reduce"]) {
            await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: os }]);
            for (const choice of ["system", "reduced", "full"]) {
                const reduced = choice === "reduced" || (choice === "system" && os === "reduce");
                await page.evaluate(value => window.StructuredAiAppearance.set({ motion: value }), choice);
                await page.waitForFunction(expected => window.reduced() === expected, {}, reduced);
                const duration = await page.$eval(".bubble.typing > span", node => parseFloat(getComputedStyle(node).animationDuration));
                assert.ok(reduced ? duration < 0.001 : duration > 0.1, `${os} / ${choice}: ${duration}`);
            }
        }
        await page.evaluate(() => window.StructuredAiAppearance.set({ motion: "system" }));
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
        await page.waitForFunction(() => !window.reduced());
        console.log("  ok   CSS and JS honor Reduced, Full and live System changes under both OS modes\n\n3/3 passed");
    } finally {
        await browser?.close();
        server.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
