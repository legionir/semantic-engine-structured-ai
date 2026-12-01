"use strict";

/*
| The console behind a reverse proxy at a sub-path (CONSOLE_BASE_PATH):
|   - the base path is normalized and cannot shadow the console's own routes;
|   - a request under it is served with it removed and remembers it;
|   - a proxy that removed it itself says so with X-Forwarded-Prefix, which
|     counts only when it names the configured base path;
|   - the page gets the marker and base-path.js first, its links prefixed;
|   - base-path.js prefixes what the scripts fetch, open and navigate to;
|   - an unknown prefix on a proxied request answers with the fix.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { Window } = require("happy-dom");

const BasePath = require("../../web/server/BasePath");
const { serveStatic } = require("../../web/server/console/static-files");

const PUBLIC = path.resolve(__dirname, "..", "..", "web", "public");
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

function get(port, url, headers = {}) {
    return new Promise((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: url, headers }, res => {
            const chunks = [];
            res.on("data", chunk => chunks.push(chunk));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        }).on("error", reject);
    });
}


async function main() {

    await test("a base path is normalized and never one of the console's own first segments", () => {
        assert.equal(BasePath.normalize("ai"), "/ai");
        assert.equal(BasePath.normalize(" /ai/ "), "/ai");
        assert.equal(BasePath.normalize("/tools/agent"), "/tools/agent");
        assert.equal(BasePath.normalize(""), "");
        assert.equal(BasePath.normalize("/"), "");
        for (const bad of ["/a b", "/a/../b", "/x?y", "http://h/ai"]) assert.equal(BasePath.normalize(bad), "", bad);
        for (const reserved of BasePath.RESERVED) assert.equal(BasePath.normalize(`/${reserved}`), "", reserved);
        assert.equal(BasePath.configured(), "", "unset: the root");
    });

    await test("a request under the base path is served with it removed and remembers it", () => {
        const under = BasePath.strip({ url: "/ai/api/state?x=1", headers: {} }, "/ai");
        assert.equal(under.url, "/api/state?x=1");
        assert.equal(under.basePath, "/ai");
        assert.equal(under.originalUrl, "/ai/api/state?x=1");
        assert.equal(BasePath.strip({ url: "/ai", headers: {} }, "/ai").url, "/");
        assert.equal(BasePath.strip({ url: "/ai?token=t", headers: {} }, "/ai").url, "/?token=t");

        const direct = BasePath.strip({ url: "/api/state", headers: {} }, "/ai");
        assert.equal(direct.url, "/api/state", "the console opened on its port works as before");
        assert.equal(BasePath.of(direct), "");
        assert.equal(BasePath.strip({ url: "/aix/y", headers: {} }, "/ai").url, "/aix/y", "only a whole segment");
        assert.equal(BasePath.of(BasePath.strip({ url: "/ai/x", headers: {} }, "")), "", "no base path, nothing removed");
    });

    await test("X-Forwarded-Prefix counts only when it names the configured base path", () => {
        const stripped = BasePath.strip({ url: "/preview/3000/a", headers: { "x-forwarded-prefix": "/ai/" } }, "/ai");
        assert.equal(stripped.url, "/preview/3000/a");
        assert.equal(stripped.basePath, "/ai");
        assert.equal(stripped.originalUrl, "/ai/preview/3000/a", "the public URL, for the preview proxy");

        const spoofed = BasePath.strip({ url: "/", headers: { "x-forwarded-prefix": "/evil" } }, "/ai");
        assert.equal(BasePath.of(spoofed), "");
        assert.equal(BasePath.of(BasePath.strip({ url: "/", headers: { "x-forwarded-prefix": "/ai" } }, "")), "");
    });

    await test("the page gets the marker and base-path.js right after its charset, its own links prefixed", () => {
        const page = "<html><head>\n<meta charset=\"utf-8\">\n<link href=\"/app.css\"><script src=\"/auth-gate.js\"></script><a href=\"//cdn/x\">x</a><a href=\"https://e/\">e</a></head></html>";
        const html = BasePath.rewriteHtml(page, "/ai");
        assert.ok(html.indexOf("<meta charset=\"utf-8\">\n<meta name=\"base-path\" content=\"/ai\">\n<script src=\"/ai/base-path.js\"></script>") > 0);
        assert.match(html, /href="\/ai\/app\.css"/);
        assert.match(html, /<script src="\/ai\/auth-gate\.js" data-entry="\/ai\/app\/main\.js"><\/script>/);
        assert.match(html, /href="\/\/cdn\/x"/, "protocol-relative left alone");
        assert.match(html, /href="https:\/\/e\/"/);
        assert.equal(BasePath.rewriteHtml(page, ""), page, "at the root nothing changes");
        assert.match(BasePath.rewriteHtml("<head><title>t</title>", "/ai"), /^<head>\n<meta name="base-path"/);
    });

    await test("an unknown prefix on a proxied request answers with the setting that fixes it", () => {
        assert.deepEqual(BasePath.notFoundBody({ url: "/ai/", headers: {} }), { error: "not found" }, "not proxied: plain");
        const hint = BasePath.notFoundBody({ url: "/ai/", headers: { "x-forwarded-for": "10.0.0.1" } });
        assert.match(hint.hint, /CONSOLE_BASE_PATH=\/ai/);
        assert.deepEqual(BasePath.notFoundBody({ url: "/api/nope", headers: { "x-forwarded-for": "10.0.0.1" } }), { error: "not found" });
    });

    const server = http.createServer((req, res) => {
        BasePath.strip(req, "/ai");
        serveStatic(req, res, new URL(req.url, "http://x").pathname);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    await test("served under /ai: the console page links every asset through /ai; at the root it is unchanged", async () => {
        const page = await get(port, "/ai/");
        assert.equal(page.status, 200);
        assert.match(page.body, /<meta name="base-path" content="\/ai">/);
        assert.doesNotMatch(page.body, /(?:href|src)="\/(?!ai\/|\/)/, "no root-relative asset left");
        assert.match(page.body, /rel="modulepreload" href="\/ai\/app\/main\.js"/);

        const asset = await get(port, "/ai/app/main.js");
        assert.equal(asset.status, 200);
        assert.match(asset.headers["content-type"], /javascript/);

        const root = await get(port, "/");
        assert.equal(root.status, 200);
        assert.doesNotMatch(root.body, /base-path/);

        const stripped = await get(port, "/", { "x-forwarded-prefix": "/ai" });
        assert.match(stripped.body, /src="\/ai\/auth-gate\.js"/, "a proxy that removed the prefix gets the same page");
    });

    server.close();

    await test("base-path.js prefixes fetch, EventSource, WebSocket, window.open, history and followed links", async () => {
        const window = new Window({ url: "https://host.example/ai/console" });
        const calls = [];
        window.fetch = url => (calls.push(["fetch", url]), Promise.resolve());
        window.EventSource = function (url) { calls.push(["sse", url]); };
        window.WebSocket = function (url) { calls.push(["ws", url]); };
        window.open = url => calls.push(["open", url]);
        window.document.write("<html><head><meta name=\"base-path\" content=\"/ai\"></head><body><a id=\"l\" href=\"/projects/p1\">p</a></body></html>");
        window.eval(fs.readFileSync(path.join(PUBLIC, "base-path.js"), "utf8"));

        window.fetch("/api/state");
        window.fetch("/ai/api/state");
        window.fetch("https://other/x");
        new window.EventSource("/api/events");
        new window.WebSocket("/api/terminal");
        window.open("/console");
        window.history.pushState({}, "", "/projects/p2");

        assert.deepEqual(calls, [
            ["fetch", "/ai/api/state"],
            ["fetch", "/ai/api/state"],
            ["fetch", "https://other/x"],
            ["sse", "/ai/api/events"],
            ["ws", "wss://host.example/ai/api/terminal"],
            ["open", "/ai/console"]
        ]);
        assert.equal(window.location.pathname, "/ai/projects/p2");

        const link = window.document.getElementById("l");
        link.addEventListener("click", event => event.preventDefault());
        link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
        assert.equal(link.getAttribute("href"), "/ai/projects/p1");
        await window.happyDOM.close();
    });

    await test("without the marker base-path.js changes nothing", async () => {
        const window = new Window({ url: "https://host.example/console" });
        const fetch = () => Promise.resolve();
        window.fetch = fetch;
        window.document.write("<html><head></head><body></body></html>");
        window.eval(fs.readFileSync(path.join(PUBLIC, "base-path.js"), "utf8"));
        assert.equal(window.fetch, fetch);
        assert.equal(window.__structuredAiBasePath, "");
        await window.happyDOM.close();
    });

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
}


main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
