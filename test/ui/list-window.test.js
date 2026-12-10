"use strict";

/*
|--------------------------------------------------------------------------
| Windowed lists (Q7-5)
|--------------------------------------------------------------------------
|
| Long lists (the 2000-entry log ring, the console event buffer) render
| only the viewport window plus overscan, with spacers keeping the scroll
| height. These tests cover the window math (pure) and the component
| contract: spacers present, every row reachable by scrolling, full
| render below the item threshold or when disabled.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const results = [];


async function test(name, fn) {

    try {

        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);

    } catch (error) {

        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);

    }

}


async function main() {

    const mod =
        await import(
            pathToFileURL(
                path.join(harness.PUBLIC_DIR, "ui", "list-window.js")
            ).href
        );
    const { windowRange, WindowedList } = mod;
    const { html } = await import(
        pathToFileURL(
            path.join(harness.PUBLIC_DIR, "app", "dom.js")
        ).href
    );
    const { h, render } = await import(
        pathToFileURL(
            path.join(harness.PUBLIC_DIR, "vendor", "preact.module.js")
        ).href
    );

    await test("an empty list windows to nothing", () => {

        assert.deepStrictEqual(
            windowRange(0, 0, 400, 44),
            { start: 0, end: 0 }
        );

    });

    await test("the first viewport starts at row zero with overscan", () => {

        assert.deepStrictEqual(
            windowRange(2000, 0, 400, 44),
            { start: 0, end: Math.ceil(400 / 44) + 6 }
        );

    });

    await test("a scrolled window brackets the visible rows", () => {

        const range = windowRange(2000, 440, 400, 44);

        assert.ok(range.start <= 10 - 6);
        assert.ok(range.end >= 20 + 6);
        assert.ok(range.end - range.start < 60);

    });

    await test("the window never leaves the list", () => {

        const range = windowRange(100, 100000, 400, 44);

        assert.strictEqual(range.end, 100);
        assert.ok(range.start <= range.end);

    });

    await test("garbage inputs clamp instead of throwing", () => {

        assert.deepStrictEqual(
            windowRange(-5, -10, -10, 0),
            { start: 0, end: 0 }
        );

    });

    await test("below the threshold every row renders with no spacers", async () => {

        const host = document.createElement("div");
        document.body.append(host);

        const items = Array.from({ length: 10 }, (_, i) => i);

        render(
            h(WindowedList, {
                items,
                listClass: "log-list",
                renderRow: item => html`<li key=${item}>${`row ${item}`}</li>`
            }),
            host
        );

        const list = host.querySelector("ul");

        assert.ok(list);
        assert.strictEqual(list.querySelectorAll("li").length, 10);
        assert.strictEqual(
            list.querySelectorAll(".wind-spacer").length,
            0
        );
        assert.strictEqual(list.dataset.windowed, undefined);

        render(null, host);
        host.remove();

    });

    await test("a long list renders a window with spacers, not every row", async () => {

        const host = document.createElement("div");
        document.body.append(host);

        const items = Array.from({ length: 500 }, (_, i) => i);

        render(
            h(WindowedList, {
                items,
                listClass: "log-list",
                rowH: 44,
                viewH: 400,
                renderRow: item => html`<li key=${item}>${`row ${item}`}</li>`
            }),
            host
        );

        const list = host.querySelector("ul");

        assert.ok(list);
        assert.strictEqual(list.dataset.windowed, "1");

        const rows = list.querySelectorAll("li");
        const spacers = list.querySelectorAll(".wind-spacer");

        assert.ok(rows.length < 500, `mounted ${rows.length} rows`);
        assert.ok(rows.length > 0);
        assert.strictEqual(spacers.length, 1);

        const total =
            [...spacers].reduce(
                (sum, el) => sum + parseInt(el.style.height, 10),
                0
            ) +
            (rows.length - spacers.length) * 44;

        assert.strictEqual(total, 500 * 44);

        render(null, host);
        host.remove();

    });

    await test("without a measurable box every row renders (layout-free pages)", async () => {

        const host = document.createElement("div");
        document.body.append(host);

        const items = Array.from({ length: 500 }, (_, i) => i);

        render(
            h(WindowedList, {
                listClass: "log-list",
                items,
                renderRow: item => html`<li key=${item}>${`row ${item}`}</li>`
            }),
            host
        );

        const list = host.querySelector("ul");

        assert.ok(list);
        assert.strictEqual(list.dataset.windowed, undefined);
        assert.strictEqual(list.querySelectorAll("li").length, 500);

        render(null, host);
        host.remove();

    });

    await test("disabled renders every row for uneven heights", async () => {

        const host = document.createElement("div");
        document.body.append(host);

        const items = Array.from({ length: 100 }, (_, i) => i);

        render(
            h(WindowedList, {
                items,
                disabled: true,
                listClass: "log-list",
                renderRow: item => html`<li key=${item}>${`row ${item}`}</li>`
            }),
            host
        );

        const list = host.querySelector("ul");

        assert.strictEqual(list.querySelectorAll("li").length, 100);
        assert.strictEqual(
            list.querySelectorAll(".wind-spacer").length,
            0
        );

        render(null, host);
        host.remove();

    });

    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    process.exit(failed.length === 0 ? 0 : 1);

}

main();
