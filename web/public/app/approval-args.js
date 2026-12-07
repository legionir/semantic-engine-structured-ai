/*
|--------------------------------------------------------------------------
| What an approval would run, shown by kind (plan S7)
|--------------------------------------------------------------------------
|
| A command is shown as the command, a patch as a diff with one line per
| row, a file write as its path (and where that path really lands, when a
| symlink or ".." takes it elsewhere) plus the content. Anything else is
| the formatted JSON. Nothing is shortened.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";


const SHOWN = new Set(["command", "path", "paths", "patch", "content", "old_string", "new_string"]);


function kindOf(line) {
    if (line.startsWith("@@")) return "hunk";
    if (line.startsWith("+++") || line.startsWith("---")) return "note";
    if (line.startsWith("+")) return "add";
    if (line.startsWith("-")) return "del";
    return "context";
}


function Diff({ patch }) {
    return html`<div class="diff-block approval-diff" role="table" aria-label="Diff">
        ${patch.split("\n").map((line, index) => html`<div class=${`diff-line ${kindOf(line)}`} key=${index} role="row">
            <span class="diff-number" aria-hidden="true">${index + 1}</span>
            <span class="diff-sign" aria-hidden="true"></span>
            <span class="diff-text">${line}</span>
        </div>`)}
    </div>`;
}


function Path({ value, resolved }) {
    const real = resolved && resolved[value];
    return html`<li><code>${value}</code>${real ? html` <span class="warn approval-real-path">→ really <code>${real}</code></span>` : null}</li>`;
}


export function ApprovalArguments({ request }) {

    const args = request.arguments && typeof request.arguments === "object" ? request.arguments : {};
    const resolved = request.resolved_paths || {};
    const paths = [...(typeof args.path === "string" ? [args.path] : []), ...(Array.isArray(args.paths) ? args.paths.map(String) : [])];
    const rest = Object.fromEntries(Object.entries(args).filter(([key]) => !SHOWN.has(key)));
    const block = (label, text, className = "") => html`<h4>${label}</h4><pre class=${`approval-text ${className}`}>${text}</pre>`;

    return html`<div class="approval-args">
        ${typeof args.command === "string" ? block("Command", args.command, "approval-command") : null}
        ${paths.length ? html`<h4>${paths.length > 1 ? "Paths" : "Path"}</h4><ul class="approval-paths">${paths.map(value => html`<${Path} key=${value} value=${value} resolved=${resolved} />`)}</ul>` : null}
        ${typeof args.patch === "string" ? html`<h4>Patch</h4><${Diff} patch=${args.patch} />` : null}
        ${typeof args.content === "string" ? block("Content", args.content) : null}
        ${typeof args.old_string === "string" ? block("Replace", args.old_string) : null}
        ${typeof args.new_string === "string" ? block("With", args.new_string) : null}
        ${Object.keys(rest).length || !Object.keys(args).length ? block("Arguments", JSON.stringify(rest, null, 2)) : null}
    </div>`;
}
