"use strict";

/*
|--------------------------------------------------------------------------
| Swallowed errors stay explained and within budget (plan D9)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const check = require(path.join(REPO, "ci", "check-catches.js"));
const BestEffort = require(path.join(REPO, "agent", "runtime", "BestEffort.js"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.stack}`);
    }
}

(async () => {

    await test("every empty catch in the code says why, and the total is at most half the audit's 159", () => {
        const result = check.report();
        assert.deepEqual(result.unexplained.map(entry => `${entry.file}:${entry.line}`), []);
        assert.ok(result.total <= check.budget(), `${result.total} > ${check.budget()}`);
        assert.ok(check.budget() * 2 <= 159);
    });

    await test("the scanner sees empty catches and handlers, not braces inside strings or comments", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catches-"));
        const file = path.join(dir, "sample.js");
        fs.writeFileSync(file, [
            "try { a(); } catch {}",
            "try { a(); } catch (e) { /* gone already */ }",
            "try { a(); } catch (e) { log(e); }",
            "p.catch(() => {});",
            "const text = \"catch {}\"; // catch {}",
            "// the result is optional",
            "q.catch(() => null);",
            "r.catch(error => log(error));"
        ].join("\n"));
        const found = check.scan(file);
        fs.rmSync(dir, { recursive: true, force: true });
        assert.deepEqual(found.map(entry => [entry.line, entry.kind, entry.reasoned]), [
            [1, "block", false],
            [2, "block", true],
            [4, "handler", false],
            [7, "handler", true]
        ]);
    });

    await test("BestEffort helpers swallow only the routine failure they name", async () => {
        assert.equal(BestEffort.removeFile(path.join(os.tmpdir(), "does-not-exist-" + process.pid)), false);
        assert.equal(BestEffort.kill(null, "SIGTERM"), false);
        assert.equal(BestEffort.kill({ kill() { throw new Error("ESRCH"); } }, "SIGTERM"), false);
        assert.deepEqual(BestEffort.parseJson("{\"a\":1}"), { a: 1 });
        assert.equal(BestEffort.parseJson("not json", "fallback"), "fallback");
        assert.equal(BestEffort.realpath("/no/such/path/here"), "/no/such/path/here");
        assert.equal(await BestEffort.settle(Promise.reject(new Error("closed"))), undefined);
        const rejected = Promise.reject(new Error("raced"));
        assert.equal(BestEffort.observed(rejected), rejected);
        await assert.rejects(rejected, /raced/);
    });

    await test("a failed retention sweep or discovery is logged, not dropped", async () => {
        const { logs } = require(path.join(REPO, "agent", "runtime", "LogStore.js"));
        const handler = logs.failed("retention", "retention sweep failed");
        assert.equal(await Promise.reject(new Error("disk full")).catch(handler), undefined);
        assert.ok(logs.list({ source: "retention" }).some(entry => /retention sweep failed: disk full/.test(entry.message)));
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
})();
