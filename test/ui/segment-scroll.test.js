"use strict";

/*
| UI-5.5 (B7): a segmented control that does not fit the viewport scrolls
| instead of squeezing, and the tapped segment glides to the middle.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { Window } = require("happy-dom");

const PUBLIC_DIR = path.join(__dirname, "..", "..", "web", "public");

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

    const { installSegmentScroll } = await import(require("url").pathToFileURL(
        path.join(PUBLIC_DIR, "ui", "segment.js")
    ).href);

    await test("a tap on a segment scrolls it to the middle of the row", async () => {

        const window = new Window();
        const document = window.document;
        document.body.innerHTML = [
            "<div class='segmented' id='row'>",
            "<button class='segment'>One</button>",
            "<button class='segment' id='middle'>Two</button>",
            "<button class='segment'>Three</button>",
            "</div>"
        ].join("");

        const calls = [];
        const segment = document.getElementById("middle");
        segment.scrollIntoView = options => calls.push(options);

        installSegmentScroll(document);
        segment.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

        assert.deepEqual(calls, [{ inline: "center", block: "nearest", behavior: "smooth" }]);
        await window.happyDOM.close();
    });

    await test("clicks outside a segmented control scroll nothing, and installing twice keeps one listener", async () => {

        const window = new Window();
        const document = window.document;
        document.body.innerHTML = "<div id='row'><button class='segment'>One</button></div>";

        const calls = [];
        const segment = document.querySelector(".segment");
        segment.scrollIntoView = options => calls.push(options);

        installSegmentScroll(document);
        installSegmentScroll(document);
        segment.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

        assert.deepEqual(calls, []);
        await window.happyDOM.close();
    });

    await test("the segmented row scrolls with snap, per the stylesheet", () => {

        const css = fs.readFileSync(path.join(PUBLIC_DIR, "styles", "controls.css"), "utf8");
        const rule = css.match(/\.segmented\s*\{[^}]*\}/);
        assert.ok(rule, "the .segmented rule exists");
        assert.match(rule[0], /overflow-x:\s*auto/);
        assert.match(rule[0], /scroll-snap-type:\s*x\s+proximity/);
        assert.match(css, /\.segmented \.segment\s*\{[^}]*scroll-snap-align:\s*center/);
    });

    await test("both entrypoints install the segment scroll", () => {
        for (const entry of ["app/console.js", "home/home.js"]) {
            const source = fs.readFileSync(path.join(PUBLIC_DIR, entry), "utf8");
            assert.match(source, /installSegmentScroll\(\)/, entry);
        }
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
