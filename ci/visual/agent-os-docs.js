"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule } = require("./harness");
const { waitFor } = require("../../test/helpers/wait-for");
const sqliteInventory = require("../../test/agent-os/fixtures/sqlite-tables.json");

const admin = "agent-os-docs-fixture-admin-long";
const scoped = "agent-os-docs-fixture-scoped-long";
const projects = ["prj-docs-alpha", "prj-docs-bravo"];
const titles = ["Alpha docs", "Bravo docs"];
const readme = "# Alpha project documentation\n\nStart here for the synthetic project.\n\n- Read the setup overview.\n- Check ordinary Unicode: résumé, 東京.\n\n<em>Printed as text, not rendered.</em>\n";
const guides = "# Alpha docs folder guide\n\nOnly the selected project can provide this note.\n";
const other = "# Bravo project documentation\n\nA different file under the same name.\n";
const panel = ".os-window.is-active .os-project-docs";
const tests = ".os-window.is-active .os-project-tests";
const api = ".os-window.is-active .os-project-api";
const symbols = ".os-window.is-active .os-project-symbols";
const database = ".os-window.is-active .os-project-database";
const cases = `<?xml version="1.0" encoding="UTF-8"?><testsuite name="Fixture suite" tests="4" failures="1" errors="1" skipped="1">
<testcase name="checks résumé &lt;case&gt;"><failure message="Synthetic detail withheld">Synthetic stdout withheld</failure></testcase>
<testcase name="setup issue"><error>Secret-looking synthetic report log</error></testcase>
<testsuite name="Browser fixtures" tests="2" skipped="1"><testcase name="passes"/><testcase name="later"><skipped/></testcase></testsuite></testsuite>`;
const archived = '<testsuite name="Other project" tests="1" skipped="1"><testcase name="only other"><skipped/></testcase></testsuite>';

function reference(otherProject = false) {
    const inline = otherProject ? { "/calendar": { get: { summary: "Read calendar" } } } : {
        "/records": { get: { summary: "List project records" }, post: { summary: "Add a record" } },
        "/records/{id}": { parameters: [{ in: "path", name: "id", required: true }],
            get: { summary: "Read a record", parameters: [{ in: "query", name: "format", example: "withheld fixture parameter value" }, { $ref: "https://fixture.invalid/parameter" }],
                responses: { 200: { description: "withheld fixture response description" }, 404: { $ref: "https://fixture.invalid/response" } } },
            delete: { summary: "Legacy removal", deprecated: true } },
        "/reference": { $ref: "https://fixture.invalid/not-opened.json" },
        ...Object.fromEntries(Array.from({ length: 26 }, (_, index) => [`/z-example-${index}`, { head: { summary: "Synthetic example" } }]))
    };
    return JSON.stringify({ openapi: "3.1.0", info: { title: otherProject ? "Bravo API" : "Alpha API reference", version: "2026.1" },
        servers: [{ url: "https://fixture.invalid/not-called" }], paths: inline });
}

function symbolIndex(otherProject) {
    const definition = (name, path, line, extra = {}) => ({ _type: "tag", name, path, line, kind: "function", ...extra });
    const records = otherProject ? [definition("bravoOnly", "src/calendar.js", 12)] : [
        definition("loadRecord", "src/records/load.js", 22, { scope: "RecordStore", pattern: "https://fixture.invalid/not-followed" }),
        definition("saveRecord", "src/records/save.js", 47, { scope: "RecordStore" }),
        definition("Model<record>", "src/records/model.ts", 86, { kind: "class" }),
        definition("outside", "/fixture-private-path/do-not-display.js", 1),
        ...Array.from({ length: 27 }, (_, index) => definition(`task${String(index).padStart(2, "0")}`, "src/tasks.js", index + 1))
    ];
    return [{ _type: "ptag", name: "JSON_OUTPUT_VERSION", path: "1.0" }, ...records].map(row => JSON.stringify(row)).join("\n") + "\n";
}

async function seed(base, root) {
    for (const [i, id] of projects.entries()) {
        const answer = await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${admin}` },
            body: JSON.stringify({ id, name: titles[i], folder: `fixture-${i}`, createIfMissing: true, autoStart: false }) });
        const response = await answer.json();
        assert.equal(answer.status, 201);
        const directory = path.join(root, `fixture-${i}`, "files");
        assert.equal(response.project.rootPath, directory);
        fs.writeFileSync(path.join(directory, "README.md"), i === 0 ? readme : other);
        if (i === 0) {
            fs.mkdirSync(path.join(directory, "docs"));
            fs.writeFileSync(path.join(directory, "docs", "README.md"), guides);
            fs.writeFileSync(path.join(directory, "docs", "openapi.json"), '{"openapi":"2.0"}');
            fs.writeFileSync(path.join(directory, "CONTRIBUTING.md"), Buffer.alloc(128 * 1024 + 1, 65));
            fs.writeFileSync(path.join(directory, "CHANGELOG.md"), Buffer.from([0x41, 0xfe, 0x42]));
            fs.mkdirSync(path.join(directory, "reports"));
            fs.writeFileSync(path.join(directory, "reports", "sqlite-tables.json"), Buffer.from("SQLite format 3\0"));
            fs.writeFileSync(path.join(directory, "reports", "tags.jsonl"), "{invalid json fixture}");
            fs.writeFileSync(path.join(directory, "reports", "junit.xml"), '<testsuite tests="9"><testcase name="incomplete"/></testsuite>');
        } else fs.writeFileSync(path.join(directory, "CHANGELOG.md"), "");
        fs.writeFileSync(path.join(directory, "junit.xml"), i === 0 ? cases : archived);
        fs.writeFileSync(path.join(directory, "openapi.json"), reference(i !== 0));
        fs.writeFileSync(path.join(directory, "tags.jsonl"), symbolIndex(i !== 0));
        const table = sqliteInventory.find(row => row.name === "records");
        const sqlite = i ? [{ ...table, name: "calendar_items" }] : [...sqliteInventory.map(row => row.name === "records" ? { ...row, columns: [
            { cid: 0, name: "record_id", notnull: 1, pk: 1, hidden: 0 },
            { cid: 1, name: "display name", notnull: 0, pk: 0, hidden: 3, dflt_value: "fixture default withheld" }
        ] } : row),
            { ...table, schema: "temp", name: "temporary-table-fixture" },
            ...Array.from({ length: 27 }, (_, idx) => ({ ...table, name: `synthetic_table_${idx + 1}` }))];
        sqlite[0] = { ...sqlite[0], rowData: "must not display fixture rows", sql: "https://fixture.invalid/unused" };
        fs.writeFileSync(path.join(directory, "sqlite-tables.json"), JSON.stringify(i ? sqlite : { format: "agent-os-sqlite-inventory", schemaVersion: 1, tables: sqlite }));
    }
}

async function launchProject(page, title) {
    const trigger = await page.waitForFunction(name => [...document.querySelectorAll("#os-projects .os-project-open")].find(node => node.textContent === name), {}, title);
    await trigger.asElement().click();
    await page.waitForFunction(name => document.querySelector(".os-window.is-active h2")?.textContent === name, {}, title);
}

async function show(page, doc, expectation) {
    if (doc) await page.select(`${panel} select`, doc);
    await page.click(`${panel} button`);
    await page.waitForFunction((selector, phrase) => document.querySelector(`${selector} [role=status]`)?.textContent.includes(phrase), {}, panel, expectation);
}

async function preview(page, text) {
    assert.equal(await page.$eval(`${panel} pre`, node => node.textContent), text);
    assert.equal(await page.$(`${panel} pre em`), null, "document markup must remain inert plain text");
}

async function screenshot(page, output, suffix) {
    if (!output) return;
    await page.$eval(panel, element => element.scrollIntoView({ block: "nearest" }));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: path.join(output, `agent-os-project-docs-${suffix}.png`) });
}

async function showReport(page, report, phrase) {
    await page.select(`${tests} select`, report);
    await page.click(`${tests} button`);
    await page.waitForFunction((selector, expected) => document.querySelector(`${selector} [role=status]`)?.textContent.includes(expected), {}, tests, phrase);
}

async function checkReports(page, size, out, requests) {
    const before = requests.length;
    if (size !== "wide") await page.click(`${panel} summary`);
    await page.click(`${tests} summary`);
    assert.equal(requests.length, before, "opening Test results does not prefetch a report");
    if (size === "scoped") {
        await showReport(page, "junit.xml", "requires Console admin");
        assert.equal(await page.$(`${tests} .os-project-test-counts`), null);
        assert.deepEqual(requests.slice(before), [{ method: "GET", projectId: projects[0], path: "junit.xml" }]);
        return;
    }
    if (size === "wide") {
        await showReport(page, "junit.xml", "1 test case");
        assert.deepEqual(await page.$$eval(`${tests} .os-project-test-counts strong`, tags => tags.map(node => node.textContent)), ["0", "0", "0", "1"]);
        await showReport(page, "reports/junit.xml", "not available in this project");
        assert.equal(await page.$(`${tests} .os-project-test-counts`), null);
        await page.click('[aria-label="Close Bravo docs"]');
        await launchProject(page, titles[0]);
        await page.click(`${panel} summary`); // Minimize cleared the docs text but left the panel expanded.
        await page.click(`${tests} summary`);
    }
    await showReport(page, "junit.xml", "4 test cases");
    assert.deepEqual(await page.$$eval(`${tests} .os-project-test-counts strong`, tags => tags.map(node => node.textContent)), ["1", "1", "1", "1"]);
    assert.deepEqual(await page.$$eval(`${tests} .os-project-test-issues li`, tags => tags.map(node => node.textContent)),
        ["Failed: checks résumé <case> · Fixture suite", "Error: setup issue · Fixture suite"]);
    const text = await page.$eval(tests, node => node.textContent);
    assert(!text.includes("withheld") && !text.includes("synthetic report log"));
    const callsBeforeSuite = requests.length;
    const suitePanel = `${tests} .os-project-test-suites`;
    await page.click(`${suitePanel} summary`);
    assert.deepEqual(await page.$$eval(`${suitePanel} li > strong`, nodes => nodes.map(node => node.textContent)), ["Fixture suite", "Browser fixtures"]);
    const counts = await page.$$eval(`${suitePanel} li`, nodes => nodes.map(node => node.textContent));
    assert.match(counts[0], /0 passed · 1 failed · 1 error · 0 skipped/);
    assert.match(counts[1], /1 passed · 0 failed · 0 errors · 1 skipped/);
    await page.type(`${suitePanel} input`, "Browser");
    assert.deepEqual(await page.$$eval(`${suitePanel} li > strong`, nodes => nodes.map(node => node.textContent)), ["Browser fixtures"]);
    assert.equal(await page.$eval(`${suitePanel} [role=status]`, node => node.textContent), "Showing 1 of 1 suite.");
    assert.equal(requests.length, callsBeforeSuite, "filtering and expanding suites do not fetch a file or run a test");
    if (out) {
        await page.$eval(suitePanel, element => element.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({ path: path.join(out, `agent-os-project-tests-${size}.png`) });
    }
    await showReport(page, "reports/junit.xml", "not a supported, consistent JUnit");
    assert.equal(await page.$(`${tests} .os-project-test-counts`), null);
    assert.deepEqual(requests.slice(before).map(item => [item.projectId, item.path]), [
        ...(size === "wide" ? [[projects[1], "junit.xml"], [projects[1], "reports/junit.xml"]] : []),
        [projects[0], "junit.xml"], [projects[0], "reports/junit.xml"]]);
}

async function showReference(page, filename, phrase) {
    await page.select(`${api} select`, filename);
    await page.click(`${api} .os-project-file-controls button`);
    await page.waitForFunction((selector, val) => document.querySelector(`${selector} [role=status]`)?.textContent.includes(val), {}, api, phrase);
}

async function checkReference(page, size, out, requests) {
    await page.click(`${tests} summary`);
    const before = requests.length;
    await page.click(`${api} summary`);
    assert.equal(requests.length, before, "opening API reference does not prefetch files");
    if (size === "scoped") {
        await showReference(page, "openapi.json", "requires Console admin");
        assert.equal(await page.$(`${api} .os-project-api-operations`), null);
        assert.deepEqual(requests.slice(before), [{ method: "GET", projectId: projects[0], path: "openapi.json" }]);
        return;
    }
    const operationList = () => page.$$eval(`${api} .os-project-api-operation`, list => list.map(item => item.textContent));
    await showReference(page, "openapi.json", "Saved API reference");
    assert.equal((await operationList()).length, 25);
    const referenceText = await page.$eval(api, node => node.textContent);
    assert(referenceText.includes("1 referenced entry was not opened"));
    assert(!referenceText.includes("fixture.invalid"));
    assert.equal(await page.$(`${api} a`), null, "there are no callable links or actions in the saved reference");
    const next = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === "Next operations"), {}, api);
    await next.asElement().click();
    assert.equal((await operationList()).length, 5);
    await page.type(`${api} input`, "/records");
    assert.deepEqual(await operationList(), ["GET /records", "POST /records", "GET /records/{id}", "DELETE /records/{id}"]);
    assert.equal(requests.length, before + 1, "paging and filtering operate locally");
    const detail = `${api} .os-project-api-operations > li:nth-child(3) .os-project-operation-details`;
    await page.click(`${detail} summary`);
    const inline = await page.$eval(detail, node => node.innerText);
    assert.match(inline, /id · path · required/);
    assert.match(inline, /format · query/);
    assert.match(inline, /404 · referenced definition not opened/);
    assert.match(inline, /Some entries were not shown/);
    assert.doesNotMatch(inline, /withheld fixture|fixture\.invalid/);
    assert.equal(requests.length, before + 1, "expanding operation details makes no request");
    if (out) {
        await page.$eval(detail, element => element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({ path: path.join(out, `agent-os-project-api-${size}.png`) });
    }
    await showReference(page, "docs/openapi.json", "not supported OpenAPI");
    assert.equal(await page.$(`${api} .os-project-api-operations`), null);
    if (size === "wide") {
        await launchProject(page, titles[1]);
        await page.click(`${api} summary`);
        await showReference(page, "openapi.json", "Saved API reference");
        assert.deepEqual(await operationList(), ["GET /calendar"]);
        await showReference(page, "docs/openapi.json", "not available in this project");
        assert.equal(await page.$(`${api} .os-project-api-operations`), null);
    }
    assert.deepEqual(requests.slice(before).map(item => [item.projectId, item.path]), [
        [projects[0], "openapi.json"], [projects[0], "docs/openapi.json"],
        ...(size === "wide" ? [[projects[1], "openapi.json"], [projects[1], "docs/openapi.json"]] : [])]);
}

async function checkSymbols(page, size, out, requests) {
    await launchProject(page, titles[0]);
    const before = requests.length;
    await page.click(`${symbols} summary`);
    assert.equal(requests.length, before, "opening Code index does not scan or prefetch files");
    const show = async (file, phrase) => {
        await page.select(`${symbols} select`, file);
        await page.click(`${symbols} .os-project-file-controls button`);
        await page.waitForFunction((panel, text) => document.querySelector(`${panel} [role=status]`)?.textContent.includes(text), {}, symbols, phrase);
    };
    const shown = () => page.$$eval(`${symbols} li code`, nodes => nodes.map(node => node.textContent));
    if (size === "scoped") {
        await show("tags.jsonl", "requires Console admin");
        assert.deepEqual(await shown(), []);
        assert.deepEqual(requests.slice(before), [{ method: "GET", projectId: projects[0], path: "tags.jsonl" }]);
        return;
    }
    await show("tags.jsonl", "Saved code index");
    assert.equal((await shown()).length, 25);
    assert.deepEqual((await shown()).slice(0, 3), ["loadRecord", "saveRecord", "Model<record>"]);
    assert.match(await page.$eval(symbols, el => el.textContent), /1 record was omitted.*src\/records\/load\.js:22/s);
    assert.doesNotMatch(await page.$eval(symbols, el => el.textContent), /fixture\.invalid|fixture-private-path|bravoOnly/);
    assert.equal(await page.$(`${symbols} a`), null);
    assert.equal(await page.$(`${symbols} record`), null);
    const next = await page.waitForFunction(panel => [...document.querySelectorAll(`${panel} button`)].find(node => node.textContent === "Next symbols"), {}, symbols);
    await next.asElement().click();
    assert.equal((await shown()).length, 5);
    await page.type(`${symbols} input`, "RECORD");
    assert.deepEqual(await shown(), ["loadRecord", "saveRecord", "Model<record>"]);
    assert.equal(requests.length, before + 1, "paging and filtering never read referenced files");
    if (out) {
        await page.$eval(symbols, el => el.scrollIntoView({ block: "center" }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({ path: path.join(out, `agent-os-project-symbols-${size}.png`) });
    }
    await show("reports/tags.jsonl", "not a supported, bounded Ctags");
    assert.deepEqual(await shown(), []);
    if (size === "wide") {
        await launchProject(page, titles[1]);
        await page.click(`${symbols} summary`);
        await show("tags.jsonl", "Saved code index");
        assert.deepEqual(await shown(), ["bravoOnly"]);
        await page.click('[aria-label="Minimize Bravo docs"]');
        assert.equal(await page.$('.os-project-symbols li code'), null, "hidden workspace discards symbols");
        await launchProject(page, titles[1]);
        await show("reports/tags.jsonl", "not available in this project");
        assert.deepEqual(await shown(), []);
    }
    assert.deepEqual(requests.slice(before).map(item => [item.projectId, item.path]), [
        [projects[0], "tags.jsonl"], [projects[0], "reports/tags.jsonl"],
        ...(size === "wide" ? [[projects[1], "tags.jsonl"], [projects[1], "reports/tags.jsonl"]] : [])]);
}

async function checkDatabase(page, size, out, requests) {
    await launchProject(page, titles[0]);
    const before = requests.length;
    await page.click(`${database} summary`);
    assert.equal(requests.length, before, "opening Database tables does not fetch or connect to a database");
    const show = async (file, phrase) => {
        await page.select(`${database} select`, file);
        await page.click(`${database} .os-project-file-controls button`);
        await page.waitForFunction((panel, text) => document.querySelector(`${panel} [role=status]`)?.textContent.includes(text), {}, database, phrase);
    };
    const shown = () => page.$$eval(`${database} .os-project-api-operations > li > code`, nodes => nodes.map(node => node.textContent));
    if (size === "scoped") {
        await show("sqlite-tables.json", "requires Console admin");
        assert.deepEqual(await shown(), []);
        assert.deepEqual(requests.slice(before), [{ method: "GET", projectId: projects[0], path: "sqlite-tables.json" }]);
        return;
    }
    await show("sqlite-tables.json", "Saved SQLite inventory");
    assert.equal((await shown()).length, 25);
    const text = await page.$eval(database, node => node.textContent);
    assert.match(text, /2 internal, unsupported or non-main records were omitted.*record_keys.*WITHOUT ROWID.*record_index.*View · 1 column.*records.*STRICT/s);
    assert.doesNotMatch(text, /fixture\.invalid|sqlite_schema|temporary-table-fixture|calendar_items|fixture rows/);
    assert.equal(await page.$(`${database} a`), null);
    const next = await page.waitForFunction(panel => [...document.querySelectorAll(`${panel} button`)].find(node => node.textContent === "Next objects"), {}, database);
    await next.asElement().click();
    assert.equal((await shown()).length, 5);
    await page.type(`${database} input`, "RECORD");
    assert.deepEqual(await shown(), ["record_keys", "record_index", "records"]);
    assert.equal(requests.length, before + 1, "paging and filtering stay local");
    const columnPanel = `${database} .os-project-db-columns`;
    await page.click(`${columnPanel} summary`);
    const flags = await page.$eval(columnPanel, el => el.innerText);
    assert.match(flags, /record_id · Primary key 1 · Declared NOT NULL/);
    assert.match(flags, /display name · Generated/);
    assert.doesNotMatch(flags, /default withheld/);
    assert.equal(requests.length, before + 1, "opening column metadata does not fetch anything");
    if (out) {
        await page.$eval(columnPanel, el => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.screenshot({ path: path.join(out, `agent-os-project-database-${size}.png`) });
    }
    await show("reports/sqlite-tables.json", "not a supported, bounded SQLite");
    assert.deepEqual(await shown(), []);
    if (size === "wide") {
        await launchProject(page, titles[1]);
        await page.click(`${database} summary`);
        await show("sqlite-tables.json", "Saved SQLite inventory");
        assert.deepEqual(await shown(), ["calendar_items"]);
        await show("reports/sqlite-tables.json", "not available in this project");
        assert.deepEqual(await shown(), []);
    }
    assert.deepEqual(requests.slice(before).map(item => [item.projectId, item.path]), [
        [projects[0], "sqlite-tables.json"], [projects[0], "reports/sqlite-tables.json"],
        ...(size === "wide" ? [[projects[1], "sqlite-tables.json"], [projects[1], "reports/sqlite-tables.json"]] : [])]);
}

async function main([out]) {
    const puppeteer = loadModule(["puppeteer-core"]), executable = findBrowser();
    assert.ok(puppeteer && executable, "The docs fixture requires optional puppeteer-core and local Chrome.");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-docs-fixture-"));
    const registry = path.join(root, "projects");
    Object.assign(process.env, { PROJECTS_ROOT: registry, STRUCTURED_AI_ROOT: path.join(root, "core"),
        STRUCTURED_AI_TRUST_FILE: path.join(root, "trusted-workspaces.json"), CONSOLE_FILE_MANAGER_ENABLED: "true",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [projects[0]], permissions: ["project:read"] } }) });
    let app, browser;
    try {
        app = await bootApp(admin);
        await seed(app.base, registry);
        browser = await launch(puppeteer, executable);
        for (const [size, token] of [["wide", admin], ["narrow", admin], ["scoped", scoped]]) {
            const context = await browser.createBrowserContext();
            try {
                const page = await context.newPage();
                await page.setViewport({ width: size === "narrow" ? 390 : 1280, height: size === "narrow" ? 940 : 840, isMobile: size === "narrow", deviceScaleFactor: 1 });
                const requests = [], writes = [], errors = [], externalApi = [];
                page.on("pageerror", error => errors.push(error.message));
                let delayGuide = false, held;
                await page.setRequestInterception(true);
                page.on("request", req => {
                    const url = new URL(req.url());
                    if (url.hostname === "fixture.invalid") externalApi.push(url.href);
                    if (url.pathname.startsWith("/api/files") && req.method() !== "GET") writes.push(req.method());
                    if (url.pathname === "/api/files/download") {
                        const item = { method: req.method(), projectId: url.searchParams.get("projectId"), path: url.searchParams.get("path") };
                        requests.push(item);
                        if (delayGuide && item.path === "docs/README.md") { held = req; return; }
                    }
                    req.continue().catch(error => { if (!/already handled|Target closed|Invalid InterceptionId|Session closed/i.test(error.message)) errors.push(error.message); });
                });
                await page.goto(`${app.base}/desktop.html?token=${token}`, { waitUntil: "load" });
                await launchProject(page, titles[0]);
                if (size === "wide") await page.click('[aria-label="Maximize Alpha docs"]');
                await page.click(`${panel} summary`);
                assert.deepEqual(requests, [], "opening the panel does not fetch a document");
                if (size === "scoped") {
                    await show(page, null, "requires Console admin");
                    assert.equal(await page.$(`${panel} pre`), null);
                    assert.equal(await page.$(`${panel} a`), null);
                    assert.deepEqual(requests, [{ method: "GET", projectId: projects[0], path: "README.md" }]);
                } else {
                    await show(page, null, "Read-only text");
                    await preview(page, readme);
                    assert.deepEqual(requests, [{ method: "GET", projectId: projects[0], path: "README.md" }]);
                    const link = await page.$eval(`${panel} a`, node => node.getAttribute("href"));
                    assert.deepEqual(Object.fromEntries(new URL(link, app.base).searchParams), { project: projects[0], open: "project-text", file: "README.md" });
                    await screenshot(page, out, size);
                    if (size === "wide") {
                        const editor = await context.newPage();
                        try {
                            await editor.goto(app.base + link, { waitUntil: "load" });
                            await editor.waitForSelector(".file-editor-modal .files-editor-path");
                            assert.equal(await editor.$eval(".file-editor-modal .files-editor-path", node => node.textContent), "README.md");
                            assert.equal(await editor.$(".file-editor-modal textarea"), null);
                            assert.equal(new URL(editor.url()).searchParams.get("project"), projects[0]);
                        } finally { await editor.close(); }
                        delayGuide = true;
                        await page.select(`${panel} select`, "docs/README.md");
                        await page.click(`${panel} button`);
                        await waitFor(() => Boolean(held), { label: "held exact nested documentation request" });
                        await show(page, "CONTRIBUTING.md", "128 KiB preview limit");
                        delayGuide = false;
                        await held.continue().catch(() => {}); // The superseded browser request may already be canceled.
                        assert.equal(await page.$(`${panel} pre`), null);
                        await show(page, "CHANGELOG.md", "not supported UTF-8 text");
                        await show(page, "docs/README.md", "Read-only text");
                        await preview(page, guides);
                        await page.click('[aria-label="Minimize Alpha docs"]');
                        assert.equal(await page.$(".os-project-docs pre"), null, "minimizing drops the document text");
                        await launchProject(page, titles[1]);
                        await page.click(`${panel} summary`);
                        await show(page, "README.md", "Read-only text");
                        await preview(page, other);
                        await show(page, "docs/README.md", "not available in this project");
                        assert.equal(await page.$(`${panel} pre`), null);
                        await show(page, "CHANGELOG.md", "is empty");
                        assert.deepEqual(requests.map(({ projectId, path: file }) => [projectId, file]), [
                            [projects[0], "README.md"], [projects[0], "docs/README.md"], [projects[0], "CONTRIBUTING.md"],
                            [projects[0], "CHANGELOG.md"], [projects[0], "docs/README.md"], [projects[1], "README.md"],
                            [projects[1], "docs/README.md"], [projects[1], "CHANGELOG.md"]
                        ]);
                    }
                }
                await checkReports(page, size, out, requests);
                await checkReference(page, size, out, requests);
                await checkSymbols(page, size, out, requests);
                await checkDatabase(page, size, out, requests);
                assert.deepEqual(externalApi, []);
                assert.deepEqual(writes, []);
                assert.deepEqual(errors, []);
            } finally { await context.close(); }
        }
        console.log("PASS: real Chrome verified exact project Documentation, saved JUnit results, offline OpenAPI reference, saved code indexes and SQLite inventories, including file gates, limits, stale reads and no writes or API calls.");
    } finally {
        if (browser) await browser.close();
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error.stack); process.exitCode = 1; });
