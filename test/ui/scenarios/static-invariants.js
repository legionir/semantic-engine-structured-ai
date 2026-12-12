"use strict";

/*
| Reactive console — static invariants of the app modules and the vendored renderer
|
| Runs inside reactive.test.js. It reads the sources only; no console is booted.
*/

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const harness = require("../harness");

const APP = path.join(harness.PUBLIC_DIR, "app");
const VENDOR = path.join(harness.PUBLIC_DIR, "vendor");


module.exports = async function StaticInvariants({ test }) {

    const VIEWS = [
        "chat.js", "execution-view.js", "event-view.js", "plan-view.js",
        "discussion-view.js", "composer-view.js", "approval-state.js",
        "markdown.js", "dom.js", "store.js", "runtime-state.js",
        "execution-model.js", "conversation-model.js", "discussion-model.js"
    ];

    await test("no app module builds markup from strings", () => {
        for (const file of fs.readdirSync(APP).filter(name => name.endsWith(".js"))) {
            const source = fs.readFileSync(path.join(APP, file), "utf8")
                .replace(/\/\*[\s\S]*?\*\//g, "");
            assert.doesNotMatch(
                source,
                /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write/,
                file
            );
        }
        assert.ok(VIEWS.every(file => fs.existsSync(path.join(APP, file))), "the view and model modules exist");
    });

    await test("models and the store do not touch the DOM", () => {
        for (const file of ["store.js", "runtime-state.js", "execution-model.js", "conversation-model.js", "discussion-model.js", "stream-preview.js", "snapshot-state.js"]) {
            const source = fs.readFileSync(path.join(APP, file), "utf8");
            assert.doesNotMatch(source, /\bdocument\.|\bwindow\./, file);
        }
    });

    await test("the browser modules import the vendored renderer by relative URL only", () => {
        for (const file of fs.readdirSync(APP).filter(name => name.endsWith(".js"))) {
            const source = fs.readFileSync(path.join(APP, file), "utf8");
            for (const match of source.matchAll(/from\s+"([^"]+)"/g)) {
                assert.match(match[1], /^\.{1,2}\//, `${file} imports ${match[1]}`);
            }
        }
    });

    await test("the controller modules import each other without a cycle", () => {
        const edges = new Map();
        for (const file of fs.readdirSync(APP).filter(name => name.endsWith(".js"))) {
            const source = fs.readFileSync(path.join(APP, file), "utf8");
            edges.set(file, [...source.matchAll(/from\s+"\.\/([^"]+)"/g)].map(match => match[1]));
        }
        const done = new Set();
        const visit = (file, trail) => {
            assert.ok(!trail.includes(file), `import cycle: ${[...trail, file].join(" -> ")}`);
            if (done.has(file)) return;
            for (const next of edges.get(file) || []) visit(next, [...trail, file]);
            done.add(file);
        };
        for (const file of edges.keys()) visit(file, []);
    });

    await test("the vendored files are the ones the manifest pins", () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(VENDOR, "manifest.json"), "utf8"));
        const entries = Object.entries(manifest.files || {});
        assert.ok(entries.length >= 3, "preact, htm and signals-core are pinned");
        for (const [file, meta] of entries) {
            const digest = crypto.createHash("sha256").update(fs.readFileSync(path.join(VENDOR, file))).digest("hex");
            assert.equal(digest, meta.sha256, file);
        }
    });

    await test("long content scrolls instead of being cut off (Plan dialog, home page)", () => {
        const css = file => fs.readFileSync(path.join(harness.PUBLIC_DIR, file), "utf8");
        const rule = (source, selector) => {
            const at = source.indexOf(`${selector} {`);
            assert.ok(at >= 0, `${selector} has a rule`);
            return source.slice(at, source.indexOf("}", at));
        };
        /* .modal is a capped flex column with overflow hidden: the body must shrink and scroll */
        assert.match(rule(css("styles/execution.css"), "\n.modal"), /display: flex;[\s\S]*overflow: hidden/);
        const body = rule(css("styles/execution.css"), ".modal-body");
        for (const part of [/overflow: auto/, /flex: 1 1 auto/, /min-height: 0/]) assert.match(body, part);
        /* inside the Plan dialog nothing caps or clips the plan, so the body is the one scroller */
        const app = css("app.css");
        assert.doesNotMatch(rule(app, ".plan-modal-content"), /max-height|overflow: hidden/);
        assert.match(rule(app, ".plan-modal-content .plan-view"), /overflow: visible/);
        /* the desktop panel keeps its own scroller inside the grid row */
        assert.match(rule(css("styles/panels.css"), ".plan-view"), /overflow: auto; flex: 1 1 auto; min-height: 0/);
        /* a body's overflow becomes the window's: the home page must not inherit the console's hidden one */
        assert.match(rule(css("styles/base.css"), "\nbody"), /overflow: hidden/);
        assert.match(rule(css("styles/home.css"), "\nbody.home-page"), /overflow-y: auto/);
    });

    await test("mobile: the home FAB clears the tab bar, the Usage dialog scrolls only its table, a skill's switch stays in its row", () => {
        const css = file => fs.readFileSync(path.join(harness.PUBLIC_DIR, file), "utf8");
        const rule = (source, selector) => {
            const at = source.indexOf(`${selector} {`);
            assert.ok(at >= 0, `${selector} has a rule`);
            return source.slice(at, source.indexOf("}", at));
        };
        /* phones pin the tabs to the bottom: the New project FAB floats above the bar, not over it */
        const homeMobile = css("styles/home-mobile.css");
        const fabMedia = homeMobile.slice(homeMobile.indexOf("@media (max-width: 639.98px)"));
        assert.match(rule(fabMedia, ".s-fab"), /bottom: calc\(70px \+ env\(safe-area-inset-bottom, 0px\)\)/);
        /* a grid item keeps its content's minimum width: the usage children shrink, so the
           480px table scrolls inside .table-scroll instead of widening the whole dialog */
        const discussion = css("styles/dialogs-discussion.css");
        assert.match(rule(discussion, ".usage-view > *"), /min-width: 0/);
        assert.match(rule(discussion, ".usage-table"), /min-width: 480px/);
        /* phones: the date ranges wrap onto two lines; none hides in a sideways scroll strip */
        const ranges = discussion.slice(discussion.indexOf("@media (max-width: 639.98px)"));
        assert.match(rule(ranges, ".usage-toolbar .usage-range"), /flex-wrap: wrap/);
        assert.match(rule(ranges, ".usage-toolbar .usage-range"), /overflow-x: visible/);
        /* the skill list scrolls: a row never shrinks below its content, so a wrapped
           switch stays inside the row, hugging its right edge */
        const commands = css("styles/dialogs-commands.css");
        assert.match(rule(commands, "\n.skill-row"), /flex: 0 0 auto/);
        assert.match(rule(commands, ".skill-row-head button.skill-enabled"), /margin-inline-start: auto/);
    });

    await test("the writing window fades at both edges, and the centering marks are single-line", () => {
        const css = file => fs.readFileSync(path.join(harness.PUBLIC_DIR, file), "utf8");
        const rule = (source, selector) => {
            const at = source.indexOf(`${selector} {`);
            assert.ok(at >= 0, `${selector} has a rule`);
            return source.slice(at, source.indexOf("}", at));
        };
        /* the pending model text sits in a fixed-height window that fades to fully transparent top and bottom */
        const partial = rule(css("styles/panels.css"), ".bubble.pending .partial");
        assert.match(partial, /height: 116px/, "a fixed window, no scroller");
        assert.match(partial, /overflow: hidden/);
        assert.match(partial, /mask-image: linear-gradient\(to bottom, transparent 0%/, "starts fully transparent");
        assert.match(partial, /transparent 100%\)/, "ends fully transparent");
        assert.match(partial, /-webkit-mask-image/, "the webkit spelling too");
        assert.doesNotMatch(partial, /overflow: auto/, "it must never scroll");
        /* one-line glyph marks stay centered */
        assert.match(rule(css("styles/workbench-approval.css"), ".step-mark"), /line-height: 1/);
        assert.match(rule(css("styles/workbench-approval.css"), ".step-mark"), /text-align: center/);
        /* the active phase reads as the open card, not the first one by accident */
        assert.match(rule(css("styles/panels.css"), ".plan-phase[open]"), /border-color/);
        assert.match(rule(css("styles/panels.css"), ".plan-phase[open] > summary::after"), /rotate\(90deg\)/);
    });

    await test("every entry of More (the header menu, the phones' More sheet) has an icon", () => {
        const page = fs.readFileSync(path.join(harness.PUBLIC_DIR, "index.html"), "utf8");
        const start = page.indexOf('id="consoleMenu"');
        const menu = page.slice(start, page.indexOf("</nav>", start));
        const ids = [...menu.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map(match => match[1]);
        assert.ok(ids.includes("usageButton") && ids.includes("logoutButton") && ids.length >= 25, ids.join(" "));
        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", "composition.css"), "utf8");
        const box = css.slice(css.indexOf("/* icon boxes"), css.indexOf("content: \"\";", css.indexOf("/* icon boxes")));
        for (const id of ids) {
            assert.ok(box.includes(`#${id}::before`), `#${id} has the shared icon box`);
            assert.match(css, new RegExp(`#${id}::before[^{]*\\{ --i: url\\(`), `#${id} has its own icon`);
        }
    });

    await test("the Agents panel is wired into the menu, palette, phone pages, styles and docs", () => {
        const read = file => fs.readFileSync(path.join(harness.PUBLIC_DIR, file), "utf8");
        const app = name => read(path.join("app", name));

        /* the header menu carries the button, right after Skills */
        const page = read("index.html");
        const start = page.indexOf('id="consoleMenu"');
        const menu = page.slice(start, page.indexOf("</nav>", start));
        const ids = [...menu.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map(match => match[1]);
        assert.ok(ids.includes("agentsButton"), "the menu has the Agents button");
        assert.equal(ids.indexOf("agentsButton"), ids.indexOf("skillsButton") + 1, "Agents sits right after Skills");

        /* console.js imports the controller and binds the click */
        const consoleJs = app("console.js");
        /* loaded on its first use (app/lazy.js) */
        assert.match(consoleJs, /const openAgentsModal = lazy\(\(\) => import\("\.\/agents-controller\.js"\), "openAgentsModal"\)/);
        assert.match(consoleJs, /el\("agentsButton"\)\?\.addEventListener\("click", \(\) => void openAgentsModal\(\)\)/);

        /* the palette offers it too */
        assert.match(app("palette-controller.js"), /\{\s*id:\s*"agentsButton",\s*title:\s*"Agents"/);

        /* UI-2.5: Agents opens as a bottom sheet, never a phone page */
        const tabs = app("mobile-tabs.js");
        assert.doesNotMatch(tabs, /agents:\s*"agents-modal"/);
        assert.doesNotMatch(tabs, /TAB_TARGETS\s*=\s*\{[^}]*agents/);

        const agentsController = app("agents-controller.js");
        assert.match(agentsController, /createSheet\(/, "Agents opens through the shared sheet");

        /* UI-2.1: the file entry menu and folder picker open through the shared sheet, never Modal */
        const filesTransfer = app("files-transfer.js");
        assert.match(filesTransfer, /createSheet\(/, "File entry menu opens through the shared sheet");
        assert.doesNotMatch(filesTransfer, /Modal\.open/, "File menus no longer open dialogs directly");
        assert.match(agentsController, /className:\s*"agents-modal"/);

        /* the icon rules (shared box + own svg): the generic icon test derives
           them from index.html, so pin them here to keep the wiring standalone */
        const css = read("styles/composition.css");
        const box = css.slice(css.indexOf("/* icon boxes"), css.indexOf('content: "";', css.indexOf("/* icon boxes")));
        assert.ok(box.includes("#agentsButton::before"), "#agentsButton has the shared icon box");
        assert.match(css, /#agentsButton::before[^{]*\{ --i: url\(/, "#agentsButton has its own icon");

        /* the panel's own styles ship in dialogs.css */
        const dialogs = ["dialogs.css", "dialogs-discussion.css", "dialogs-commands.css"].map(file => read(`styles/${file}`)).join("\n");
        for (const selector of [".agents-body", ".agent-row", ".agents-field-error", ".agents-msg.is-success"]) {
            assert.ok(dialogs.includes(selector), `${selector} has a rule`);
        }

        /* the override knob is documented */
        const readme = fs.readFileSync(path.join(harness.PUBLIC_DIR, "..", "..", "README.md"), "utf8");
        assert.match(readme, /\|\s*`AGENT_OVERRIDES`\s*\|/, "README documents AGENT_OVERRIDES");
    });

    await test("every app module stays under the 500-line limit", () => {
        for (const file of fs.readdirSync(APP).filter(name => name.endsWith(".js"))) {
            const lines = fs.readFileSync(path.join(APP, file), "utf8").split("\n").length;
            assert.ok(lines <= 500, `${file} has ${lines} lines`);
        }
    });
};
