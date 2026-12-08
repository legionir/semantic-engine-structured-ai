"use strict";

/*
|--------------------------------------------------------------------------
| Reactive console: invariants and regressions
|--------------------------------------------------------------------------
|
| The console renders from a store through Preact views. These tests pin
| what that rewrite promised: views never build HTML from strings, the
| vendored renderer is the one the manifest names, redraws keep what the
| operator did (folded cards, scroll, a dismissed modal), a replayed
| snapshot neither re-triggers side effects nor costs a redraw per event,
| and every action that can fail says so.
|--------------------------------------------------------------------------
*/

const path = require("path");
const harness = require("./harness");


const results = [];

async function test(name, fn) {
    try {
        try {
            await fn();
        } finally {
            card.close();
        }
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
        if (process.env.UI_TRACE) console.log(error.stack);
    }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

const browser = harness.createWindow();
harness.installGlobals(browser);

const Modal = require(path.join(harness.PUBLIC_DIR, "modal.js"));

const byId = id => document.getElementById(id);
const card = harness.panels(document);
const backdrops = () =>
    [...document.body.children].filter(child => child.classList.contains("modal-backdrop"));

const errorBubbles = () =>
    [...byId("chat").querySelectorAll(".bubble")].filter(bubble => bubble.className.includes("error"));

/* a failed operation is a toast (ui/notify.js), not a chat bubble */
const errorToasts = () => [...document.querySelectorAll(".s-toast.s-toast-error")];


/* one broken scenario file must not take the whole runner down with it */
async function runScenario(name, ctx) {
    try {
        await require(name)(ctx);
    } catch (error) {
        try { card.close(); } catch { /* the dialog may never have opened */ }
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}

async function staticChecks() {

    console.log("static invariants");

    await runScenario("./scenarios/static-invariants", { test });

    console.log("\nsafe markdown");

    await runScenario("./scenarios/markdown", { test });

    console.log("\nlogin gate");

    await runScenario("./scenarios/auth-gate", { test });
}


async function behaviour() {

    console.log("\nreactive behaviour");

    const console_ = await harness.bootConsole({
        Modal,
        defaults: url =>
            url === "/api/settings" ? { settings: [] }
                : url === "/api/state" ? { turns: 1 }
                    : url === "/api/sessions" ? { current: "s-1", sessions: [] }
                        : url === "/api/projects" ? { projects: [] }
                            : {}
    });

    await settle();

    const requests = pattern => console_.posted.filter(item => pattern.test(item.url));

    await runScenario("./scenarios/rendering", { test, console_, settle, byId, card, requests });

    await runScenario("./scenarios/failures", { test, console_, settle, byId, card, backdrops, errorBubbles, errorToasts, Modal });
}


(async () => {
    await staticChecks();
    await behaviour();
    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
})();
