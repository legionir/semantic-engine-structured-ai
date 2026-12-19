"use strict";

// Linux Chrome fixture for LLM Settings. Optional puppeteer-core and axe-core.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { bootApp, findBrowser, launch, loadModule, openScreen } = require("./harness");

const TOKEN = "routing-fixture-test-token";
const MAIN = '[data-routing-role="MAIN"]';
const L1 = '[data-routing-role="L1"]';
const ORDER = ["north/reasoning-pro", "west/vendor/fast-chat", "local/local-assistant"];

async function main() {
    const puppeteer = loadModule(["puppeteer-core", "puppeteer"]);
    const axe = loadModule(["axe-core"]);
    const exe = findBrowser();
    assert.ok(exe && puppeteer && axe, "Chrome, Puppeteer and axe-core are required");
    const output = process.env.ROUTING_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), "model-routing-"));
    fs.mkdirSync(output, { recursive: true });

    const fixture = http.createServer((req, res) => {
        const model = { north: "reasoning-pro", west: "vendor/fast-chat", local: "local-assistant" }[req.url.split("/")[1]];
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ data: [{ id: model }] }));
    });
    await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
    const app = await bootApp(TOKEN, { seedDataHome() {
        process.env.PROVIDERS = JSON.stringify(["north", "west", "local"].map(id => ({
            id, type: "openai-compatible", baseUrl: `http://127.0.0.1:${fixture.address().port}/${id}/v1`, apiKey: ""
        })));
    } });
    const browser = await launch(puppeteer, exe);
    const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    const setting = async (key, value) => fetch(`${app.base}/api/settings`, {
        method: "POST", headers: auth, body: JSON.stringify({ key, value })
    });
    let page;
    try {
        assert.equal((await setting("ENDPOINT_MAIN_MODEL_CHAIN", JSON.stringify(["unknown/model"]))).status, 400);
        assert.equal((await setting("ENDPOINT_MAIN_MODEL_CHAIN", JSON.stringify([ORDER[0], ORDER[0]]))).status, 400);
        for (const [theme, width, height] of [["dark", 1440, 950], ["light", 360, 840]]) {
            const opened = await openScreen(browser, app.base, {
                name: "model routing", url: `/console?token=${TOKEN}`, click: "llmSettingsButton"
            }, { theme, width, height });
            assert.equal(opened.opened, true);
            page = opened.page;
            await page.waitForSelector(`${MAIN} .routing-add:not([disabled])`);
            const focusRouting = () => page.evaluate(() => {
                const section = document.querySelector(".model-routing");
                section.scrollIntoView({ block: "start" });
                const scroller = section.closest(".modal-body");
                if (scroller) scroller.scrollTop -= 42;
            });
            await focusRouting();
            const orderOf = role => page.$$eval(`${role} .routing-grip`, nodes => nodes.map(node => node.getAttribute("aria-label").split(", position ")[0].replace("Reorder ", "")));
            const verifyAxe = async name => {
                await page.evaluate(axe.source);
                const issues = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.map(({ id, nodes }) => ({ id, targets: nodes.map(n => n.target) })));
                assert.deepEqual(issues, [], `${name} axe`);
                console.log(`${name}: zero axe violations`);
            };
            if (width > 360) {
                assert.deepEqual(await orderOf(MAIN), []);
                for (const ref of ORDER) {
                    const model = ref.slice(ref.indexOf("/") + 1);
                    const count = (await orderOf(MAIN)).length;
                    await page.click(`${MAIN} .routing-add`);
                    await page.waitForFunction(model => [...document.querySelectorAll('.model-picker [role="option"]')].some(node => node.textContent.trim() === model), {}, model);
                    if (count === 0) await verifyAxe("provider/model picker");
                    await page.$$eval('.model-picker [role="option"]', (nodes, model) => nodes.find(node => node.textContent.trim() === model).click(), model);
                    await page.waitForFunction((selector, count) => document.querySelectorAll(`${selector} .routing-grip`).length === count, {}, MAIN, count + 1);
                }
                assert.deepEqual(await orderOf(MAIN), ORDER);
                await page.setDragInterception(true);
                const source = await page.$(`${MAIN} .routing-row:nth-child(3) .routing-grip`);
                const target = await page.$(`${MAIN} .routing-row:nth-child(1)`);
                await source.dragAndDrop(target);
                await page.waitForFunction((selector, ref) => document.querySelector(`${selector} .routing-grip`).getAttribute("aria-label").includes(ref), {}, MAIN, ORDER[2]);
                assert.deepEqual(await orderOf(MAIN), [ORDER[2], ORDER[0], ORDER[1]]);
                await page.focus(`${MAIN} .routing-row:nth-child(2) .routing-grip`);
                await page.keyboard.press("ArrowUp");
                await page.waitForFunction((selector, ref) => document.activeElement === document.querySelector(`${selector} .routing-grip`) && document.activeElement.getAttribute("aria-label").includes(ref), {}, MAIN, ORDER[0]);
                assert.deepEqual(await orderOf(MAIN), [ORDER[0], ORDER[2], ORDER[1]]);
                await page.click(`${MAIN} .routing-save`);
                await page.waitForFunction(selector => document.querySelector(`${selector} [role=status]`)?.textContent.includes("saved"), {}, MAIN);
                await page.click(`${L1} summary`);
                assert.deepEqual(await orderOf(L1), [], "L1 is independent from Main");
                await page.click(`${L1} summary`);
                const saved = await (await fetch(`${app.base}/api/settings`, { headers: auth })).json();
                assert.equal(saved.settings.find(row => row.key === "ENDPOINT_MAIN_MODEL_CHAIN").value, JSON.stringify([ORDER[0], ORDER[2], ORDER[1]]));
                const disable = await fetch(`${app.base}/api/settings/providers/north/enabled`, {
                    method: "POST", headers: auth, body: JSON.stringify({ enabled: false })
                });
                assert.equal(disable.status, 409, "providers used in a chain cannot be disabled");
            } else {
                assert.deepEqual(await orderOf(MAIN), [ORDER[0], ORDER[2], ORDER[1]], "order persisted across pages");
                await page.click(`${MAIN} .routing-row:nth-child(3) .routing-actions button:last-child`);
                assert.deepEqual(await orderOf(MAIN), [ORDER[0], ORDER[2]]);
                await page.click(`${MAIN} .routing-footer button:nth-child(2)`);
                assert.deepEqual(await orderOf(MAIN), [ORDER[0], ORDER[2], ORDER[1]]);
            }
            await focusRouting();
            const fits = await page.$eval(".model-routing", node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1);
            assert.ok(fits, `${width}px fits`);
            await page.screenshot({ path: path.join(output, `model-routing-${width}-${theme}.png`) });
            await verifyAxe(`${width}px ${theme} routing page`);
            if (width === 360) {
                await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
                const room = await page.$eval(".model-routing", node => node.scrollWidth - node.clientWidth);
                assert.ok(room <= 1, `200% text still fits: ${room}`);
                await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
                for (let count = ORDER.length; count > 0; count--) await page.click(`${MAIN} .routing-row:last-child .routing-actions button:last-child`);
                await page.click(`${MAIN} .routing-save`);
                await page.waitForFunction(selector => document.querySelector(`${selector} [role=status]`)?.textContent.includes("saved"), {}, MAIN);
                const cleared = await (await fetch(`${app.base}/api/settings`, { headers: auth })).json();
                assert.equal(cleared.settings.find(row => row.key === "ENDPOINT_MAIN_MODEL_CHAIN").value, "");
            }
            assert.deepEqual(opened.errors, [], "no page errors");
            await page.close();
            page = null;
        }
        console.log(`Verified real drag and drop, keyboard focus and order, remove/discard, saved order, and 360px / 200% fit. Captures: ${output}`);
    } catch (error) {
        if (page) await page.screenshot({ path: path.join(output, "model-routing-debug.png") });
        throw error;
    } finally {
        await browser.close();
        await app.close();
        await new Promise(resolve => fixture.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
