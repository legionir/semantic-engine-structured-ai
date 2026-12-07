"use strict";

/*
| Console behaviour — the run outcome card (UI-2.2, UI-2.3, UI-2.4)
|
| Runs inside ui.test.js, in order, against the console it booted:
| a test here may rely on what an earlier group left on the page.
*/

const assert = require("assert");

const settle = async (rounds = 8) => {
    for (let index = 0; index < rounds; index++) await new Promise(resolve => setTimeout(resolve, 0));
};


module.exports = async function RunOutcome({ test, console_ }) {

    const host = () => document.getElementById("runOutcome");
    const card = () => host()?.querySelector(".run-outcome");
    const cardText = () => card()?.textContent || "";

    await test("a failed run shows a failed card with a Retry action", () => {

        console_.send({ type: "run:start", task: "break things" });
        console_.send({ type: "run:error", message: "the endpoint is unreachable", cancelled: false });
        console_.send({ type: "run:status", status: "failed" });

        assert.ok(card(), "the outcome card is rendered");
        assert.match(cardText(), /Failed/);
        assert.match(cardText(), /the endpoint is unreachable/);

        const action = card().querySelector(".run-outcome-action");

        assert.ok(action, "the failed card offers an action");
        assert.match(action.textContent, /Retry/);
    });

    await test("a stopped run is not a failed one (U7)", () => {

        console_.send({ type: "run:start", task: "long task" });
        console_.send({ type: "run:error", message: "the run budget was spent", cancelled: true });
        console_.send({ type: "run:status", status: "cancelled" });

        assert.ok(card(), "the outcome card is rendered");
        assert.match(cardText(), /Stopped/);
        assert.doesNotMatch(cardText(), /Failed/);

        const action = card().querySelector(".run-outcome-action");

        assert.ok(action, "the stopped card offers an action");
        assert.match(action.textContent, /Resume/);
    });

    await test("a plan-only run is shown as planned without a Retry or Resume action", () => {

        console_.send({ type: "run:start", task: "plan only" });
        console_.send({ type: "run:status", status: "planned", plan_mode: true });

        assert.ok(card(), "the planned outcome card is rendered");
        assert.match(cardText(), /Planned/);
        assert.match(cardText(), /The plan was saved/);
        assert.doesNotMatch(cardText(), /Failed|Stopped/);
        assert.equal(card().querySelector(".run-outcome-action"), null);
    });

    await test("a finished run clears the card", () => {

        console_.send({ type: "run:start", task: "again" });
        console_.send({ type: "run:status", status: "done" });

        assert.equal(card(), null);
    });

    await test("the card explains what the sandbox allows (U3)", async () => {

        const { pathToFileURL } = require("url");
        const path = require("path");
        const harness = require("../harness");
        const health = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "health-controller.js")).href);

        console_.send({ type: "run:start", task: "with sandbox" });
        console_.send({ type: "run:error", message: "no OS sandbox", cancelled: false });
        console_.send({ type: "run:status", status: "failed" });

        console_.reply("/api/health", {
            status: "ok",
            sandbox: { mode: "deny", terminal: false, isolated: false }
        });

        await health.loadGatewayHealth();
        await settle();

        assert.match(
            cardText(),
            /No OS sandbox is configured, so terminal commands are disabled/,
            "the card says what the sandbox allows"
        );
    });
};
