"use strict";

/*
| Console load optimisation: the lazy-load and preload contract.
|   - main.js's static import graph is the chat's first paint only: small,
|     with chat-mount.js in it and console.js and the controllers out;
|   - main.js mounts the chat and the sandbox banner (asking /api/health),
|     then imports console.js (after the paint);
|   - the served page preloads exactly that graph, computed by the server
|     from the files (so the list cannot drift from the imports);
|   - every lazy(() => import("./x.js"), "name") names a module that exists,
|     exports that name, and stays out of the graph it was cut from;
|   - the page links one stylesheet, the bundle of index.html's own
|     stylesheets in their order, with url()s that still resolve, cached
|     with an ETag (304) and compressed.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const zlib = require("zlib");

const { serveStatic } = require("../../web/server/console/static-files");
const { moduleGraph, rebaseUrls } = require("../../web/server/console/static-cache");

const PUBLIC = path.resolve(__dirname, "..", "..", "web", "public");
const APP = path.join(PUBLIC, "app");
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
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
        }).on("error", reject);
    });
}

function decode(response) {
    const encoding = response.headers["content-encoding"];
    if (encoding === "br") return zlib.brotliDecompressSync(response.raw);
    if (encoding === "gzip") return zlib.gunzipSync(response.raw);
    return response.raw;
}

const source = name => fs.readFileSync(path.join(APP, name), "utf8");

/* every lazy(() => import("./x.js"), "name") in one app file */
function lazyViews(file) {
    return [...source(file).matchAll(/lazy\(\s*\(\)\s*=>\s*import\("\.\/([\w-]+\.js)"\),\s*"(\w+)"\s*\)/g)]
        .map(match => ({ file, module: match[1], name: match[2] }));
}

const exportsName = (module, name) => new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(source(module));


async function main() {

    const firstPaint = await moduleGraph(PUBLIC, "/app/main.js");
    const consoleGraph = await moduleGraph(PUBLIC, "/app/console.js");

    await test("main.js statically imports the chat's first paint only", () => {
        assert.ok(firstPaint.includes("/app/chat-mount.js"), "chat-mount.js is in the first paint");
        assert.ok(firstPaint.includes("/app/chat.js"));
        /* the sandbox banner is often the page's largest text: it is drawn with the chat */
        assert.ok(firstPaint.includes("/app/sandbox-notice.js") && firstPaint.includes("/app/health-controller.js"), "the sandbox banner and its health check are in the first paint");
        for (const later of ["console.js", "console-core.js", "panels-controller.js", "stream-controller.js", "settings-controller.js", "projects-controller.js"]) {
            assert.ok(!firstPaint.includes(`/app/${later}`), `${later} is not in the first paint`);
        }
        /* a hundred and thirty modules before; a few more is fine, a controller is not */
        assert.ok(firstPaint.length <= 25, `${firstPaint.length} modules: ${firstPaint.join(" ")}`);
    });

    await test("main.js draws the chat, then imports the console", () => {
        const main = source("main.js");
        const mounted = Math.max(main.indexOf("mountChat();"), main.indexOf("mountSandboxNotice();"), main.indexOf("startHealth();"));
        assert.ok(main.indexOf("mountChat();") > 0 && main.indexOf("mountSandboxNotice();") > 0 && main.indexOf("startHealth();") > 0);
        const rest = main.indexOf('await import("./console.js")');
        assert.ok(mounted > 0 && rest > mounted, "mountChat() runs before console.js is imported");
        assert.doesNotMatch(main, /^import\s+["']\.\/console\.js["']/m);
        assert.match(source("panels-controller.js"), /mountChat\(\)/, "mountViews keeps the chat mounted there");
    });

    await test("the lazy views exist, export their opener and stay out of their graph", () => {
        const fromChat = lazyViews("chat-mount.js");
        const fromConsole = lazyViews("console.js");
        assert.ok(fromChat.length >= 4, "the chat's click targets are lazy");
        assert.ok(fromConsole.length >= 4, "console.js opens its leaf views lazily");
        for (const view of [...fromChat, ...fromConsole]) {
            assert.ok(fs.existsSync(path.join(APP, view.module)), `${view.file}: ${view.module} exists`);
            assert.ok(exportsName(view.module, view.name), `${view.module} exports ${view.name}`);
        }
        for (const view of fromChat) assert.ok(!firstPaint.includes(`/app/${view.module}`), `${view.module} stays out of the first paint`);
        for (const view of fromConsole) assert.ok(!consoleGraph.includes(`/app/${view.module}`), `${view.module} stays out of console.js's static graph`);
    });

    const server = http.createServer((req, res) => serveStatic(req, res, new URL(req.url, "http://x").pathname));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const page = decode(await get(port, "/", { "accept-encoding": "gzip" })).toString("utf8");

    await test("the page preloads exactly the first paint's graph, computed by the server", () => {
        const preloads = [...page.matchAll(/<link rel="modulepreload" href="([^"]+)"[^>]*>/g)].map(match => match[1]);
        assert.deepEqual([...preloads].sort(), [...firstPaint].sort());
        assert.ok(!preloads.includes("/app/console.js"), "console.js is imported after the paint, not preloaded");
    });

    await test("the page links one stylesheet: the bundle of index.html's own, in order", async () => {
        const sourceHtml = fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8");
        const sources = [...sourceHtml.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]);
        assert.ok(sources.length > 30, "index.html keeps its stylesheets as separate files");
        const links = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]);
        assert.deepEqual(links, ["/styles/bundle/console.css"]);
        const bundle = await get(port, links[0]);
        assert.equal(bundle.status, 200);
        assert.match(bundle.headers["content-type"], /^text\/css/);
        const css = bundle.raw.toString("utf8");
        let at = -1;
        for (const url of sources) {
            const part = rebaseUrls(fs.readFileSync(path.join(PUBLIC, url), "utf8"), url, links[0]);
            const found = css.indexOf(part, at + 1);
            assert.ok(found > at, `${url} is in the bundle, after the one before it`);
            at = found;
        }
        for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
            if (/^data:/.test(match[1])) continue;
            const target = new URL(match[1], `http://x${links[0]}`).pathname;
            assert.ok(fs.existsSync(path.join(PUBLIC, target)), `${match[1]} resolves to ${target}`);
        }
    });

    await test("the bundle revalidates with its ETag and is compressed", async () => {
        const first = await get(port, "/styles/bundle/console.css", { "accept-encoding": "gzip, br" });
        assert.equal(first.headers["cache-control"], "no-cache");
        assert.equal(first.headers["content-encoding"], "br");
        assert.match(first.headers.etag, /^"[\w-]+"$/);
        const plain = await get(port, "/styles/bundle/console.css");
        assert.deepEqual(decode(first), plain.raw);
        const again = await get(port, "/styles/bundle/console.css", { "if-none-match": first.headers.etag });
        assert.equal(again.status, 304);
        assert.equal(again.raw.length, 0);
        const home = decode(await get(port, "/home.html", { "accept-encoding": "gzip" })).toString("utf8");
        assert.ok(!home.includes("/styles/bundle/"), "only the console page is bundled");
    });

    await new Promise(resolve => server.close(resolve));

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    if (passed !== results.length) process.exitCode = 1;
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
