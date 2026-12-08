"use strict";

/*
| Console behaviour — Thinking is clamped with More / Less (C3-1, U9)
|
| Runs inside ui.test.js after usage-this-run. A long reasoning block shows
| a few lines (no inner scroller) with More; More shows it all, Less folds
| it again; a short one has no button. Toggling keeps the chat where the
| reader is: the chat scroller moves by exactly how far the button moved.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function ThinkingClampScenario({ test, console_ }) {

    const chat = () => document.getElementById("chat");
    const step = iteration => ({ turn_id: "turn-think", scope: "main_agent", agent: "main_agent", iteration });
    const long = Array.from({ length: 30 }, (_, index) => `step ${index + 1} of the reasoning`).join("\n");

    await test("C3-1 / U9: a long Thinking block is clamped with More / Less, a short one has no button", async () => {

        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "think hard", turn_id: "turn-think", at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "thinking", content: "short thought", model: "m-1", ...step(1), at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "thinking", content: long, model: "m-1", ...step(2), at: Date.now() } });

        const longBlock = () => [...chat().querySelectorAll(".bubble.thinking")].find(node => node.textContent.includes("step 30 of"));
        await waitFor(longBlock, { label: "the long thinking block" });
        const block = longBlock();
        const short = [...chat().querySelectorAll(".bubble.thinking")].find(node => node.textContent.includes("short thought"));

        assert.equal(short.querySelector(".thinking-more"), null, "a short block has nothing more to show");
        assert.ok(short.querySelector(".thinking-clamp.clamped"), "it is still capped (a wrapped line would fit the cap anyway)");

        const box = block.querySelector(".thinking-clamp");
        const more = block.querySelector(".thinking-more");
        assert.ok(box.classList.contains("clamped"), "clamped by default");
        assert.equal(box.getAttribute("data-lines"), "8", "to 8 lines");
        assert.ok(more, "a More button");
        assert.equal(more.textContent, "More");
        assert.equal(more.getAttribute("aria-expanded"), "false");

        more.dispatch("click");
        await waitFor(() => block.querySelector(".thinking-more").textContent === "Less", { label: "More turning into Less" });
        assert.equal(block.querySelector(".thinking-clamp").classList.contains("clamped"), false, "More shows it all");
        assert.equal(block.querySelector(".thinking-more").getAttribute("aria-expanded"), "true");

        block.querySelector(".thinking-more").dispatch("click");
        await waitFor(() => block.querySelector(".thinking-more").textContent === "More", { label: "Less folding it" });
        assert.ok(block.querySelector(".thinking-clamp").classList.contains("clamped"), "Less folds it again");
    });

    await test("C3-1 / U9: toggling keeps the reader's place (the scroller follows the button)", async () => {

        const block = [...chat().querySelectorAll(".bubble.thinking")].find(node => node.textContent.includes("step 30 of"));
        const button = () => block.querySelector(".thinking-more");
        const scroller = chat();

        /* happy-dom has no layout: the button reports a position the test moves */
        let top = 300;
        const node = button();
        node.getBoundingClientRect = () => ({ top, bottom: top + 44, left: 0, right: 80, width: 80, height: 44 });

        scroller.scrollTop = 120;
        const before = scroller.scrollTop;
        node.dispatch("click");
        await waitFor(() => button().textContent === "Less", { label: "expanded" });
        assert.strictEqual(button(), node, "the same button, kept in place");
        assert.equal(scroller.scrollTop, before, "the button did not move: no jump at all");

        /* Less from far down the open block: the button comes up 500px, the chat follows it */
        scroller.scrollTop = 900;
        const at = scroller.scrollTop;
        node.dispatch("click");
        top = -200;
        await waitFor(() => button().textContent === "More", { label: "folded" });
        assert.equal(scroller.scrollTop, at - 500, "scrolled by the button's move, so it stays under the reader's eye");
        delete node.getBoundingClientRect;
    });

    await test("C3-1 / U9: the inner 320px scroller is gone", () => {
        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", "panels-chat.css"), "utf8");
        assert.doesNotMatch(css, /\.thinking-content \{ max-height: 320px; overflow: auto; \}/);
        assert.match(css, /\.thinking-clamp\.clamped \{[^}]*max-height: calc\(var\(--thinking-lines, 8\) \* 1lh\);[^}]*overflow: hidden;/);
    });
};
