"use strict";

/*
| G6-3 MCP connection form (no browser needed).
| Server env accepts a JSON object OR plain KEY=VALUE lines (# comments
| allowed), so connecting a server never requires writing raw JSON.
| Vault references pass through untouched.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log("  ok   " + name);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log("  FAIL " + name);
        console.log("       " + error.message);
    }
}

async function main() {
    console.log("mcp env form");

    const mod = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "mcp-view.js")).href);
    const { parseEnvInput } = mod;

    await test("KEY=VALUE lines need no JSON", () => {
        assert.deepEqual(parseEnvInput("GITHUB_TOKEN=ghp_xxx\nNODE_ENV=production"), {
            GITHUB_TOKEN: "ghp_xxx",
            NODE_ENV: "production",
        });
    });

    await test("# comments and blank lines are ignored", () => {
        assert.deepEqual(parseEnvInput("# personal token\nA=1\n\nB=2"), { A: "1", B: "2" });
    });

    await test("a JSON object still works", () => {
        assert.deepEqual(parseEnvInput('{"A":"1","B":"2"}'), { A: "1", B: "2" });
    });

    await test("vault references pass through untouched", () => {
        assert.deepEqual(parseEnvInput("GITHUB_TOKEN=" + "${env:GITHUB_TOKEN}"), { GITHUB_TOKEN: "${env:GITHUB_TOKEN}" });
    });

    await test("empty input means no env", () => {
        assert.equal(parseEnvInput(""), undefined);
        assert.equal(parseEnvInput("   "), undefined);
    });

    const failed = results.filter((r) => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
