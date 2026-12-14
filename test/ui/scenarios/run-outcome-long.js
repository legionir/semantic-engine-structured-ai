"use strict";

/*
| Console behaviour — a long failure on the run outcome card
|
| A provider error plus WindDown's plan summary ("Plan progress: … Remaining
| steps: a; b; …; and N more.") filled a phone screen and could not be
| closed. The body is capped with Show more, the steps are a short list with
| a count, and × hides the card for that run while Retry stays in reach.
| Runs inside ui.test.js, after run-outcome.js.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");

const STEPS = Array.from({ length: 10 }, (_, index) => `GAP step number ${index + 1}`);
const LONG = "API Error 429: openai-compatible answered HTTP 429 (429): Rate limit exceeded: free-models-per-day. " +
    "The run failed before it could finish. Plan progress: 92 step(s) done, 11 open; next: GAP step number 1. " +
    `Remaining steps: ${STEPS.join("; ")}; and 1 more.`;


module.exports = async function RunOutcomeLong({ test, console_ }) {

    const host = () => document.getElementById("runOutcome");
    const card = () => host()?.querySelector(".run-outcome");
    const fail = (message, runId) => {
        console_.send({ type: "run:start", task: "long failure", run_id: runId });
        console_.send({ type: "run:error", message, cancelled: false, at: Date.now() });
        console_.send({ type: "run:status", status: "failed" });
    };

    await test("a long failure is clamped, lists three steps with a count, and expands", async () => {

        fail(LONG, "run-long-1");
        await waitFor(() => card(), { label: "the failed card", timeoutMs: 2000 });

        const body = card().querySelector(".run-outcome-body");
        assert.ok(body.classList.contains("is-clamped"), "the body is clamped");
        assert.match(card().textContent, /Rate limit exceeded/);
        assert.doesNotMatch(body.querySelector(".run-outcome-text").textContent, /Remaining steps:/, "the steps are not in the paragraph");

        const items = () => [...card().querySelectorAll(".run-outcome-steps-list li")];
        assert.equal(items().length, 3, "three steps while collapsed");
        assert.match(card().querySelector(".run-outcome-steps-title").textContent, /\(11\)/, "the count includes the steps not listed");
        assert.match(card().querySelector(".run-outcome-steps-more").textContent, /\+8 more/);

        const more = card().querySelector(".run-outcome-more");
        assert.equal(more.getAttribute("aria-expanded"), "false");
        more.dispatchEvent(new window.Event("click", { bubbles: true }));
        await waitFor(() => card().classList.contains("is-expanded"), { label: "the card expanding", timeoutMs: 2000 });

        assert.equal(items().length, 10, "every listed step once expanded");
        assert.ok(!card().querySelector(".run-outcome-body").classList.contains("is-clamped"));
        assert.equal(card().querySelector(".run-outcome-more").textContent, "Show less");
        assert.ok(card().querySelector(".run-outcome-action"), "Retry stays outside the scrolling body");
        assert.equal(card().querySelector(".run-outcome-body .run-outcome-action"), null);
    });

    await test("× hides the card for that run only; the next failure shows it again", async () => {

        const close = card().querySelector(".run-outcome-dismiss");
        assert.ok(close, "the card has a close button");
        assert.match(close.getAttribute("aria-label"), /Dismiss/);
        assert.equal(close.textContent, "×");

        close.dispatchEvent(new window.Event("click", { bubbles: true }));
        await waitFor(() => !card(), { label: "the card hiding", timeoutMs: 2000 });

        fail("the endpoint is unreachable", "run-long-2");
        await waitFor(() => card(), { label: "the next run's card", timeoutMs: 2000 });
        assert.ok(!card().querySelector(".run-outcome-body").classList.contains("is-clamped"), "a short error is not clamped");
        assert.equal(card().querySelector(".run-outcome-more"), null, "no Show more for a short error");
    });

    await test("the card's caps and tap targets come from tokens", () => {

        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", "ui", "status-card.css"), "utf8");
        assert.match(css, /\.run-outcome-body \{[^}]*max-height: 40vh;[^}]*overflow-y: auto/, "expanded body scrolls inside 40vh");
        assert.match(css, /\.run-outcome-body\.is-clamped \{[^}]*overflow: hidden/, "collapsed body is clamped");
        assert.match(css, /\.run-outcome-dismiss \{[^}]*min-width: var\(--tap-min\);[^}]*min-height: var\(--tap-min\)/, "× is a 44px target");
        assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "no hex colours");
    });
    await test("final-save failure is not shown as a retryable model failure", async () => {
        console_.send({ type: "run:start", task: "fixture task", run_id: "run-unsaved", turn_id: "unsaved-turn" });
        console_.send({ type: "run:status", run_id: "run-unsaved", turn_id: "unsaved-turn",
            status: "failed", model_status: "done", durability: "failed",
            error: { code: "CONVERSATION_SAVE_FAILED", message: "The conversation could not be saved.", retryable: false } });
        await waitFor(() => /Conversation not saved/.test(card()?.textContent || ""), { label: "the save-failure card", timeoutMs: 2000 });
        assert.match(card().textContent, /actions it took may already have taken effect/);
        assert.equal(card().querySelector(".run-outcome-action"), null);
        console_.send({ type: "run:status", status: "idle" });
    });

};
