"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const VIEW = "?view=desktop-widgets";
const sampleBitcoin = require("../../agent/dashboard/samples/bitcoin.json");
const sampleWeather = require("../../agent/dashboard/samples/weather.json");

async function checkLegacyWidgets(browser, base, token, out) {
    const flag = "AGENT_OS_LEGACY_WIDGET_ADAPTER";
    const original = process.env[flag];
    const oldPrivate = process.env.DASHBOARD_PRIVATE_SOURCES;
    delete process.env[flag];
    const visits = { list: 0, failure: 0 };
    const mock = http.createServer((request, response) => {
        if (request.url === "/unavailable") {
            visits.failure++;
            response.writeHead(503);
            response.end();
        } else {
            visits.list++;
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ rows: Array.from({ length: 50 }, (_, i) => ({ name: `Item ${i + 1}`, n: i + 1 })) }));
        }
    });
    await new Promise(resolve => mock.listen(0, "127.0.0.1", resolve));
    const source = `http://127.0.0.1:${mock.address().port}`;
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    async function save(id, widget) {
        const result = await fetch(`${base}/api/dashboard/widgets/${id}`, { method: "PUT", headers: auth, body: JSON.stringify(widget) });
        assert.equal(result.status, 200, await result.text());
    }
    const context = await browser.createBrowserContext();
    const dashboard = path.join(process.env.STRUCTURED_AI_DATA_HOME, "dashboard", "widgets");
    const broken = path.join(dashboard, "fixture-broken-legacy.json");
    const unchanged = () => Object.fromEntries(fs.readdirSync(dashboard).sort().map(name => [name, fs.readFileSync(path.join(dashboard, name), "utf8")]));
    const legacyApi = (suffix = "") => fetch(`${base}/api/dashboard${suffix}`, { headers: auth });
    const dataEndpoint = "/api/dashboard/widgets/legacy-list-test/data";
    const oldDataLink = "https://example.invalid/legacy-status";
    try {
        await save("legacy-list-test", { title: "Legacy list fixture", section: "A local fixture", order: -10,
            text: "Existing text and linked title", link: oldDataLink, display: "list", items: "rows", limit: 50,
            source: { url: `${source}/list` }, fields: [{ label: "Name", path: "name" }, { label: "Number", path: "n", format: "number" }] });
        await save("legacy-failure-test", { title: "Unavailable source fixture", section: "A local fixture", order: -9,
            source: { url: `${source}/unavailable` }, fields: [{ label: "Name", path: "name" }] });
        for (let index = 0; index < 24; index++) await save(`legacy-page-${index}`, {
            title: `Archive fixture ${index}`, section: `Archive ${index}`, text: `Read-only note ${index}`, order: 2000 + index
        });
        fs.writeFileSync(broken, "not-json fixture");
        const before = unchanged();
        const raw = await (await legacyApi()).json();
        const projection = await (await legacyApi(VIEW)).json();
        const originalIds = raw.sections.flatMap(section => section.widgets.map(widget => widget.id));
        const projectionIds = projection.sections.flatMap(section => section.widgets.map(widget => widget.id));
        assert.deepEqual(projectionIds, originalIds, "do not silently drop a legacy widget or section");
        assert.ok(originalIds.includes(sampleWeather.id) && originalIds.includes(sampleBitcoin.id));
        assert.equal(projection.unavailableCount, 1);
        assert.doesNotMatch(JSON.stringify(projection), /fixture-broken-legacy\.json|127\.0\.0\.1|source\.url/);
        assert.equal((await fetch(`${base}/api/dashboard${VIEW}`)).status, 401);

        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 820 });
        await page.goto(`${base}/desktop.html?token=${token}`, { waitUntil: "load" });
        const openWidgets = async () => {
            const button = await page.waitForSelector("#os-apps button:nth-child(3)");
            await button.click();
        };
        const closeWidgets = () => page.click('[aria-label="Close Widgets"]');
        const pane = ".os-window.is-active .os-widget-list";
        const widget = title => page.waitForFunction((sel, name) => [...document.querySelectorAll(`${sel} article`)].find(card => card.querySelector("h4")?.textContent === name), {}, pane, title);
        const buttonOf = async title => (await (await widget(title)).asElement().$("button"));
        const waitText = (selector, text) => page.waitForFunction((sel, wanted) => [...document.querySelectorAll(sel)].some(node => node.textContent.includes(wanted)), {}, selector, text);
        await openWidgets();
        await waitText(`${pane} [role=status]`, "Some widget definitions could not be read.");
        for (const sample of [sampleWeather, sampleBitcoin, { title: "Legacy list fixture", link: oldDataLink }]) {
            const card = (await widget(sample.title)).asElement();
            assert.deepEqual(await card.$eval("h4 a", link => [link.href, link.target, link.rel]), [sample.link, "_blank", "noopener noreferrer"]);
        }
        assert.deepEqual(visits, { list: 0, failure: 0 }, "no value fetch runs on mounting the adapter");
        process.env.DASHBOARD_PRIVATE_SOURCES = "false";
        await (await buttonOf("Legacy list fixture")).click();
        await waitText(`${pane} article [role=status]`, "values aren’t available");
        assert.equal(visits.list, 0, "the existing private-source policy refused the request");
        process.env.DASHBOARD_PRIVATE_SOURCES = "true";
        await (await buttonOf("Legacy list fixture")).click();
        await waitText(`${pane} tbody td`, "Item 50");
        assert.equal(await page.$$eval(`${pane} tbody tr`, rows => rows.length), 50);
        await (await buttonOf("Unavailable source fixture")).click();
        await waitText(`${pane} article [role=status]`, "values aren’t available");
        assert.deepEqual(visits, { list: 1, failure: 1 });
        assert.equal(await page.$$eval(`${pane} tbody tr`, rows => rows.length), 50, "a failing sibling does not drop a working list");
        if (out) {
            await page.$eval(`${pane} h4`, node => node.scrollIntoView({ block: "start" }));
            await page.screenshot({ path: path.join(out, "agent-os-legacy-widget-parity.png"), captureBeyondViewport: false });
        }
        const next = await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === "Next widgets"), {}, pane);
        await next.asElement().focus();
        await page.keyboard.press("Enter");
        await widget("Archive fixture 23");
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Previous widgets");
        assert.equal(await page.$eval(`${pane} .os-widget-pages button:last-child`, node => node.disabled), true);
        await closeWidgets();
        process.env[flag] = "0";
        assert.deepEqual(await (await legacyApi(VIEW)).json(), { enabled: false, sections: [], unavailableCount: 0 });
        assert.equal((await fetch(base + dataEndpoint + VIEW, { headers: auth })).status, 404);
        await page.setViewport({ width: 360, height: 740 });
        await openWidgets();
        await waitText(`${pane} [role=status]`, "Desktop widget adapter is disabled");
        if (out) await page.screenshot({ path: path.join(out, "agent-os-legacy-widget-disabled.png"), captureBeyondViewport: false });
        assert.equal(await page.$(`${pane} article`), null);
        assert.deepEqual(await (await legacyApi()).json(), raw, "the Home listing and source definitions stay unchanged");
        assert.equal((await fetch(base + dataEndpoint, { headers: auth })).status, 200, "Home value route still works");

        // The existing Home automatically requests value rows. Return only
        // local synthetic values for every such request, never contact a sample site.
        await page.setRequestInterception(true);
        page.on("request", request => {
            if (!new URL(request.url()).pathname.match(/^\/api\/dashboard\/widgets\/[^/]+\/data$/)) return request.continue();
            return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Local fixture source unavailable." }) });
        });
        await Promise.all([page.waitForNavigation({ waitUntil: "load" }), page.click(`${pane} a[href="/"]`)]);
        await page.waitForSelector('[data-widget="legacy-list-test"]');
        await page.waitForSelector('[data-widget="weather"]');
        assert.deepEqual(unchanged(), before, "display, failure and disabling do not write the WidgetStore");
    } finally {
        await context.close();
        await new Promise(resolve => mock.close(resolve));
        if (original === undefined) delete process.env[flag]; else process.env[flag] = original;
        if (oldPrivate === undefined) delete process.env.DASHBOARD_PRIVATE_SOURCES; else process.env.DASHBOARD_PRIVATE_SOURCES = oldPrivate;
        fs.rmSync(broken, { force: true });
    }
}

module.exports = { checkLegacyWidgets };
