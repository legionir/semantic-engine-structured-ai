"use strict";

/*
| W4-6 task templates service (no browser needed).
| Save/search/load/delete with an injected storage adapter; export,
| import-inspect and import round-trip. Delete uses Undo in the UI;
| the service contract here is last-write-wins with duplicate-name guard.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

function memStore() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)); },
        removeItem: (k) => { m.delete(k); },
    };
}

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
    console.log("task templates");

    const mod = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "task-templates.js")).href);
    const { createTaskTemplateService } = mod;

    const svc = (entries) => {
        const s = createTaskTemplateService({ storage: memStore() });
        for (const e of entries || []) s.save(e);
        return s;
    };

    await test("save requires a name and a task description", () => {
        const s = svc();
        assert.throws(() => s.save({ name: "", content: "do things" }), /name/i);
        assert.throws(() => s.save({ name: "x", content: "  " }), /description/i);
    });

    await test("duplicate names are refused without overwrite", () => {
        const s = svc([{ name: "Review", content: "review the diff" }]);
        assert.throws(() => s.save({ name: "review", content: "other" }), /already exists/i);
        s.save({ name: "review", content: "other" }, { overwrite: true });
        assert.equal(s.list().length, 1);
    });

    await test("search matches name, content and category", () => {
        const s = svc([
            { name: "Review", content: "review the diff", category: "Quality" },
            { name: "Deploy", content: "ship to staging", category: "Ops" },
        ]);
        assert.equal(s.search("review").length, 1);
        assert.equal(s.search("staging").length, 1);
        assert.equal(s.search("ops").length, 1);
        assert.equal(s.search("nope").length, 0);
    });

    await test("export/import round-trips; bad payloads are reported", () => {
        const s = svc([{ name: "Review", content: "review the diff" }]);
        const json = s.exportJson();
        const s2 = svc();
        const report = s2.inspectImport(json);
        assert.equal(report.candidateList.length, 1, "export must inspect clean: " + JSON.stringify(report));
        assert.deepEqual(report.conflicts, []);
        s2.importJson(json);
        assert.equal(s2.list().length, 1);
        assert.throws(() => s2.importJson("not json"), /./);
    });

    await test("delete removes; use marks recency", () => {
        const s = svc([{ name: "A", content: "aaa" }, { name: "B", content: "bbb" }]);
        const a = s.get("A");
        s.recordUse(a.id);
        s.remove(s.get("B").id);
        assert.equal(s.list().length, 1);
        assert.equal(s.list()[0].name, "A");
    });

    const failed = results.filter((r) => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
