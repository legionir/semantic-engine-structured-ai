/*
|--------------------------------------------------------------------------
| Walkthrough (roadmap P5-03)
|--------------------------------------------------------------------------
|
| Under a turn's git report: what the turn checked. Its test runs passed
| or failed, every command with its exit code, and the screenshots MCP
| tools returned, folded under one line. Comment puts a reply about the
| walkthrough into the message box: sent, it starts the next turn; while
| the agent works it is queued, or reaches the run with Correct now (P1-04).
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";


function seconds(ms) {

    return typeof ms === "number" ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s` : "";
}


export function commentOnWalkthrough(walk) {

    const box = document.getElementById("task");

    if (!box) return false;

    const failed = walk.commands.filter(item => !item.ok).map(item => item.command);
    const lead = failed.length ? `About the walkthrough (failed: ${failed.slice(0, 2).join(", ")}): ` : "About the walkthrough: ";

    box.value = box.value ? `${box.value.replace(/\s*$/, "")}\n${lead}` : lead;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.focus?.();
    box.setSelectionRange?.(box.value.length, box.value.length);

    return true;
}


export function Walkthrough({ walk, summary }) {

    const verdict = walk.tests.failed ? "failed" : walk.tests.passed ? "passed" : "";

    return html`
        <details class=${`walkthrough${verdict ? ` ${verdict}` : ""}`}>
            <summary><span class="walkthrough-title">Checks</span> <span class="walkthrough-summary">${summary}</span></summary>
            <ul class="walkthrough-commands">
                ${walk.commands.map(item => html`
                    <li class=${`walkthrough-command${item.ok ? " ok" : " bad"}${item.test ? " test" : ""}`}>
                        <span class="walkthrough-mark" aria-label=${item.ok ? "succeeded" : "failed"}>${item.ok ? "✓" : "✗"}</span>
                        <code title=${item.command}>${item.command}</code>
                        <span class="walkthrough-meta">${[item.test ? "test" : "", item.background ? "background" : "", item.exit_code !== null ? `exit ${item.exit_code}` : "", seconds(item.duration_ms)].filter(Boolean).join(" · ")}</span>
                    </li>`)}
            </ul>
            ${walk.images.length ? html`<p class="walkthrough-images">${walk.images.map(item => `${item.count} image${item.count === 1 ? "" : "s"} from ${item.tool}`).join(" · ")}</p>` : null}
            <button type="button" class="chip button walkthrough-comment" title="Reply about this walkthrough in the message box" onClick=${() => commentOnWalkthrough(walk)}>Comment</button>
        </details>`;
}
