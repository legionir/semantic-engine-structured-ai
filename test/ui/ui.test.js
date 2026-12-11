"use strict";

/*
| Console behaviour tests. They run against a happy-dom window loaded with
| the real index.html (see harness.js), so a selector, a nesting or an id
| that only works in a hand-written shim fails here the way it would fail
| in a browser.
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

        if (process.env.UI_TRACE) {
            console.log(error.stack);
        }
    }
}


const browser = harness.createWindow();

harness.installGlobals(browser);

const Modal =
    require(
        path.join(harness.PUBLIC_DIR, "modal.js")
    );


const card = harness.panels(document);


function backdrops() {

    return [...document.body.children].filter(
        child => child.classList.contains("modal-backdrop")
    );
}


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

async function main() {

    console.log("modal service");

    await runScenario("./scenarios/modal-service", { test, Modal, backdrops });

    console.log("\nconsole rendering");

    const console_ = await loadConsole();

    await runScenario("./scenarios/execution-card", { test, Modal, backdrops, card, console_ });

    await runScenario("./scenarios/execution-subtitle", { test, card, console_ });

    await runScenario("./scenarios/conversation", { test, card, console_ });

    await runScenario("./scenarios/settings-and-modals", { test, Modal, backdrops, card, console_ });

    await runScenario("./scenarios/providers-layers", { test, Modal, backdrops, card, console_ });

    await runScenario("./scenarios/provider-toggle", { test, Modal, console_ });

    await runScenario("./scenarios/key-bar-tabs", { test, backdrops, console_ });

    await runScenario("./scenarios/events-log", { test, Modal, backdrops, card, console_ });

    await runScenario("./scenarios/projects", { test, Modal, backdrops, card, console_ });

    console.log("\nparallel conversations, queue and notifications");

    await runScenario("./scenarios/conversations", { test, console_ });

    await runScenario("./scenarios/composer-phase", { test, console_ });

    await runScenario("./scenarios/notifications-page", { test, console_ });

    await runScenario("./scenarios/conversation-sheet", { test, console_ });

    console.log("\neach project keeps its own page");

    await runScenario("./scenarios/project-switch", { test, console_ });

    console.log("\nprojects manager and attachments");

    await runScenario("./scenarios/project-manager", { test, backdrops, console_ });

    console.log("\nlogs, terminal and files");

    await runScenario("./scenarios/operator-tools", { test, backdrops, console_ });

    console.log("\nserver readiness: clone, interrupted, system");

    await runScenario("./scenarios/server-readiness", { test, backdrops, console_ });

    console.log("\nagent quality: plan approval, cost, changes, review");

    await runScenario("./scenarios/agent-quality", { test, backdrops, console_ });

    await runScenario("./scenarios/changes-no-git", { test, backdrops, console_ });

    await runScenario("./scenarios/usage-this-run", { test, backdrops, console_ });

    await runScenario("./scenarios/usage-conversation", { test, backdrops, card, console_ });

    await runScenario("./scenarios/thinking-clamp", { test, console_ });

    await runScenario("./scenarios/interim-final", { test, card, console_ });

    await runScenario("./scenarios/plan-stale", { test, console_ });

    console.log("\nskills: the Skills panel and /skill");

    await runScenario("./scenarios/skills", { test, backdrops, console_ });

    console.log("\nagents: the Agents panel");

    await runScenario("./scenarios/agents-page", { test, backdrops, console_ });

    console.log("\nserver health chip");

    await runScenario("./scenarios/health-chip", { test, backdrops, console_ });

    await runScenario("./scenarios/connection-state", { test, console_ });

    console.log("\nviews outside the chat (no text direction)");

    await runScenario("./scenarios/direction-views", { test });

    console.log("\nphone tab bar");

    await runScenario("./scenarios/mobile-tabs", { test, backdrops, console_ });

    console.log("\nphone sheets: More and dialogs");

    await runScenario("./scenarios/phone-sheets", { test });

    console.log("\nrun outcome card");

    await runScenario("./scenarios/run-outcome", { test, backdrops, console_ });

    await runScenario("./scenarios/run-outcome-long", { test, backdrops, console_ });

    console.log("\nsandbox before a run, System → Server");

    await runScenario("./scenarios/sandbox-notice", { test, backdrops, console_ });

    console.log("\nretry, resume and deep links");

    await runScenario("./scenarios/run-replay", { test, backdrops, console_ });

    const failed =
        results.filter(item => !item.ok);

    console.log(
        `\n${results.length - failed.length}/${results.length} passed`
    );

    process.exit(failed.length === 0 ? 0 : 1);
}


/*
| Loads the canonical console renderer into the page, with stubs for the
| network and the event stream.
*/

async function loadConsole() {

    const settings = [
        {
            key: "MAX_ITERATIONS",
            group: "budget",
            type: "number",
            value: 50,
            source: "default",
            description: "Iterations before the run stops."
        },
        {
            key: "AGENT_PROXY_URL",
            group: "endpoint",
            type: "string",
            value: "socks5://proxy-user:****@proxy.local:1080",
            source: "environment",
            format: "proxy-url",
            description: "Optional outbound HTTP or SOCKS5 proxy."
        },
        {
            key: "ENDPOINT_MAIN_FALLBACKS",
            group: "endpoint.main",
            type: "string",
            value: "p1/model…",
            source: "override",
            secret: true,
            description: "Main endpoint fallbacks."
        },
        {
            key: "ENDPOINT_MAIN_MODEL",
            group: "endpoint.main",
            type: "string",
            value: "main-model",
            source: "default",
            description: "Main model."
        },
        {
            key: "ENDPOINT_L1_MODEL",
            group: "endpoint.l1",
            type: "string",
            value: "layer-model",
            source: "default",
            description: "Layer model."
        }
    ];

    return harness.bootConsole({
        Modal,
        defaults: url =>
            url === "/api/settings"
                ? { settings }
                : url === "/api/state"
                    ? { turns: 1 }
                    : url === "/api/sessions"
                        ? { current: "s-1", sessions: [] }
                        : { call: { name: "fs_read", arguments: {}, result: {} } }
    });
}


main();
