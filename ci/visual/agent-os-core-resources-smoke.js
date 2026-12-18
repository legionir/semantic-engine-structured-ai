"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { bootApp, findBrowser } = require("./harness");

async function pending(check, label, milliseconds = 8000) {
    const expires = Date.now() + milliseconds;
    while (Date.now() < expires) {
        const result = await check();
        if (result) return result;
        await wait(60);
    }
    throw new Error("Waiting for " + label);
}

async function browserChannel(url) {
    const socket = new WebSocket(url);
    await Promise.race([once(socket, "open"), wait(5000).then(() => { throw new Error("No DevTools socket"); })]);
    let last = 0;
    const requests = new Map();
    const events = [];
    socket.addEventListener("message", message => {
        const item = JSON.parse(message.data);
        if (!item.id) { events.push(item); return; }
        const request = requests.get(item.id);
        if (!request) return;
        requests.delete(item.id);
        clearTimeout(request.timeout);
        if (item.error) request.reject(new Error(item.error.message));
        else request.resolve(item.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++last;
        const timeout = setTimeout(() => { requests.delete(id); reject(new Error("DevTools timeout: " + method)); }, 5000);
        requests.set(id, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    return { socket, events, send };
}

async function main(output) {
    if (!output || !output.endsWith(".png")) throw new Error("Specify a local PNG evidence path.");
    const binary = findBrowser();
    if (!binary) throw new Error("A local Chrome executable is required.");
    const token = randomUUID();
    const app = await bootApp(token);
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-core-resources-chrome-"));
    const browser = spawn(binary, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking",
        "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + userData, "--window-size=1280,900", "about:blank"],
        { stdio: ["ignore", "pipe", "pipe"] });
    browser.stdout.resume();
    let diagnostic = "";
    browser.stderr.setEncoding("utf8").on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
    const closed = once(browser, "close");
    let socket;
    try {
        const ready = path.join(userData, "DevToolsActivePort");
        const port = await pending(() => fs.existsSync(ready) && fs.readFileSync(ready, "utf8").split("\n")[0], "Chrome port");
        const [page] = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(item => item.type === "page");
        const dev = await browserChannel(page.webSocketDebuggerUrl);
        socket = dev.socket;
        const script = async expression => {
            const reply = await dev.send("Runtime.evaluate", { expression, returnByValue: true });
            if (reply.exceptionDetails) throw new Error("Chrome fixture failed in page evaluation");
            return reply.result.value;
        };
        const hits = () => dev.events.filter(row => row.method === "Network.requestWillBeSent" &&
            row.params.request.url.startsWith(app.base + "/api/agent-os/v1/core-resource-status")).length;
        await dev.send("Network.enable");
        await dev.send("Page.navigate", { url: app.base + "/desktop.html?token=" + encodeURIComponent(token) });
        await pending(() => script(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === 'System')`), "System launcher");
        await script(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === 'System').click()`);
        await pending(() => script(`Array.from(document.querySelectorAll('summary')).some(item => item.textContent === 'Core resources')`), "resource panel");
        assert.equal(hits(), 0);
        await script(`Array.from(document.querySelectorAll('summary')).find(item => item.textContent === 'Core resources').click()`);
        const readout = () => script(`Array.from(document.querySelectorAll('p[role="status"]')).some(p => p.textContent.includes('V8 heap limit') && p.textContent.includes('accumulated CPU time'))`);
        await pending(readout, "live Core readout");
        assert.equal(hits(), 1);
        await script(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Refresh resources').click()`);
        await pending(() => hits() === 2 && readout(), "explicit refresh");
        const image = await dev.send("Page.captureScreenshot", { format: "png", fromSurface: true });
        fs.writeFileSync(output, Buffer.from(image.data, "base64"));
        await wait(350);
        assert.equal(hits(), 2);
        console.log("PASS: real Chrome System panel, manual live snapshot and refresh, no eager fetch");
    } catch (error) {
        if (diagnostic) process.stderr.write(diagnostic);
        throw error;
    } finally {
        socket?.close();
        browser.kill("SIGTERM");
        await closed;
        await app.close();
        fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3 });
    }
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
