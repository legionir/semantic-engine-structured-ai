"use strict";

/*
| Plan U1: console files are cached, revalidated and compressed.
|   - a second request with If-None-Match gets 304 and no body;
|   - Accept-Encoding: gzip (or br) gets a compressed body with Vary;
|   - HTML stays no-store, keeps its CSP and lists modulepreload links for
|     the entry's static import graph;
|   - the first load (the page, its styles and scripts, the main module
|     graph) moves at most 400 KB; a revalidating second load moves almost
|     nothing besides the page itself;
|   - an edited file is served fresh, with a new ETag.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const zlib = require("zlib");

const { serveStatic } = require("../../web/server/console/static-files");
const { staticImports } = require("../../web/server/console/static-cache");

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


async function main() {

    const server = http.createServer((req, res) => serveStatic(req, res, new URL(req.url, "http://x").pathname));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    await test("only the Desktop page allows local blob media; other CSP directives are unchanged", async () => {
        const desktop = await get(port, "/desktop.html");
        const console = await get(port, "/index.html");
        const home = await get(port, "/home.html");
        assert.equal(desktop.status, 200);
        const directives = desktop.headers["content-security-policy"].split("; ");
        assert.equal(directives.find(item => item.startsWith("media-src")), "media-src blob:");
        assert.ok(directives.includes("connect-src 'self'"));
        assert.ok(directives.includes("object-src 'none'"));
        for (const other of [console, home]) assert.doesNotMatch(other.headers["content-security-policy"], /media-src/);
    });

    await test("a second request with If-None-Match gets 304 and no body", async () => {
        const first = await get(port, "/app/main.js");
        assert.equal(first.status, 200);
        assert.equal(first.headers["cache-control"], "no-cache");
        assert.match(first.headers.etag, /^"[\w-]+"$/);
        const second = await get(port, "/app/main.js", { "if-none-match": first.headers.etag });
        assert.equal(second.status, 304);
        assert.equal(second.raw.length, 0);
        assert.equal(second.headers.etag, first.headers.etag);
        const changed = await get(port, "/app/main.js", { "if-none-match": "\"other\"" });
        assert.equal(changed.status, 200);
    });

    await test("Accept-Encoding gzip or br gets a compressed body with Vary", async () => {
        const plain = await get(port, "/app.css");
        const gzip = await get(port, "/app.css", { "accept-encoding": "gzip" });
        const br = await get(port, "/app.css", { "accept-encoding": "gzip, deflate, br" });
        assert.equal(plain.headers["content-encoding"], undefined);
        assert.equal(gzip.headers["content-encoding"], "gzip");
        assert.equal(br.headers["content-encoding"], "br");
        for (const response of [plain, gzip, br]) assert.equal(response.headers.vary, "Accept-Encoding");
        assert.ok(gzip.raw.length < plain.raw.length / 2);
        assert.deepEqual(decode(gzip), plain.raw);
        assert.deepEqual(decode(br), plain.raw);
        assert.equal(Number(gzip.headers["content-length"]), gzip.raw.length);
        const refused = await get(port, "/app.css", { "accept-encoding": "br;q=0, gzip" });
        assert.equal(refused.headers["content-encoding"], "gzip");
    });

    await test("HTML stays no-store with its CSP and preloads the entry's module graph", async () => {
        const page = await get(port, "/", { "accept-encoding": "gzip" });
        assert.equal(page.status, 200);
        assert.equal(page.headers["cache-control"], "no-store");
        assert.equal(page.headers.etag, undefined);
        assert.match(page.headers["content-security-policy"], /script-src 'self' 'sha256-[^']+'/);
        assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
        const html = decode(page).toString("utf8");
        const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"[^>]*>/g)].map(match => match[1]);
        assert.ok(preloads.includes("/app/main.js"));
        /* behind the gate, so the stylesheets and the gate load first on a slow link */
        assert.ok(html.indexOf('rel="modulepreload"') > html.indexOf('<script src="/auth-gate.js"'), "module preloads follow the gate");
        /* the first paint's graph only: the rest of the console is imported after it (console-load.test.js) */
        assert.ok(preloads.length >= 10, `${preloads.length} preloads`);
        for (const url of preloads) assert.ok(fs.existsSync(path.join(PUBLIC, url)), url);
        const home = decode(await get(port, "/home.html", { "accept-encoding": "gzip" })).toString("utf8");
        assert.match(home, /<link rel="modulepreload" href="\/home\/home\.js"[^>]*>/);
    });

    await test("first load at most 400 KB, a revalidating second load almost nothing", async () => {
        const headers = { "accept-encoding": "gzip, deflate, br" };
        const page = await get(port, "/", headers);
        const html = decode(page).toString("utf8");
        const urls = [
            ...[...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]),
            ...[...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]),
            ...[...html.matchAll(/<link rel="modulepreload" href="([^"]+)"[^>]*>/g)].map(match => match[1])
        ];
        let first = page.raw.length;
        const tags = new Map();
        for (const url of urls) {
            const response = await get(port, url, headers);
            assert.equal(response.status, 200, url);
            first += response.raw.length;
            tags.set(url, response.headers.etag);
        }
        let second = (await get(port, "/", headers)).raw.length;
        let bodies = 0;
        for (const url of urls) {
            const response = await get(port, url, { ...headers, "if-none-match": tags.get(url) });
            assert.equal(response.status, 304, url);
            bodies += response.raw.length;
        }
        second += bodies;
        console.log(`       ${urls.length + 1} files: first load ${Math.round(first / 1024)} KB, second ${Math.round(second / 1024)} KB (the page only)`);
        assert.ok(first <= 400 * 1024, `${first} bytes`);
        assert.equal(bodies, 0);
        assert.ok(second < 20 * 1024, `${second} bytes`);
    });

    await test("an edited file is served fresh with a new ETag", async () => {
        const file = path.join(PUBLIC, "app", "__u1-probe.js");
        try {
            fs.writeFileSync(file, "export const a = 1;\n");
            const first = await get(port, "/app/__u1-probe.js");
            fs.writeFileSync(file, "export const a = 22;\n");
            const later = new Date(Date.now() + 5000);
            fs.utimesSync(file, later, later);
            const second = await get(port, "/app/__u1-probe.js", { "if-none-match": first.headers.etag });
            assert.equal(second.status, 200);
            assert.notEqual(second.headers.etag, first.headers.etag);
            assert.equal(second.raw.toString(), "export const a = 22;\n");
        } finally {
            fs.rmSync(file, { force: true });
        }
    });

    await test("static imports are read from import, export-from and side-effect forms, not import()", () => {
        const found = staticImports([
            "import { a } from \"./a.js\";",
            "import b from './b.js'",
            "import \"./c.js\";",
            "export { d } from \"./d.js\";",
            "export * from \"./e.js\";",
            "const lazy = () => import(\"./lazy.js\");",
            "import {\n  f,\n  g\n} from \"./fg.js\";"
        ].join("\n"));
        assert.deepEqual(found, ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js", "./fg.js"]);
    });

    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
