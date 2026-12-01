"use strict";

/* Interactive approval prompt — EXECUTION_PLAN Phase 26. */

/*
| P0-8: an approval needs a person at a terminal. When the session reads a
| pipe (no TTY), a "y" in the input is not an operator's answer: it may be
| a script, or text a task copied in. Such a session refuses every
| approval instead of reading one from the stream.
|
| Plan S7: what is approved is shown readably and in full. A command is
| printed as the command, a patch as the diff, a file write as its path and
| content. Text over the preview limit shows its head and an explicit
| "[N more characters — v to show all]"; until the operator has asked for
| the rest with v, a y is not taken as approval.
*/

function readable(tool, args = {}) {

    const lines = [];
    const block = (label, value) => lines.push(`${label}:\n${String(value)}`);

    if (typeof args.command === "string") block("command", args.command);
    if (Array.isArray(args.paths) && args.paths.length) lines.push(`paths: ${args.paths.join(", ")}`);
    if (typeof args.path === "string") lines.push(`path: ${args.path}`);
    if (typeof args.patch === "string") block("patch", args.patch);
    if (typeof args.content === "string") block("content", args.content);
    if (typeof args.old_string === "string") block("replace", args.old_string);
    if (typeof args.new_string === "string") block("with", args.new_string);

    const shown = new Set(["command", "paths", "path", "patch", "content", "old_string", "new_string"]);
    const rest = Object.fromEntries(Object.entries(args || {}).filter(([key]) => !shown.has(key)));

    if (Object.keys(rest).length || !lines.length) lines.push(JSON.stringify(rest, null, 2));

    return lines.join("\n");
}


function createApprovalHandler({
    readAnswer,
    colours,
    output = process.stdout,
    interactive = true
} = {}) {
    return async (evaluation, args) => {

        /* how much is printed before "v to show all" */
        const preview = 4000;
        const text = readable(evaluation.tool, args || {});
        const hidden = Math.max(0, text.length - preview);
        const indent = value => value.replace(/\n/g, "\n    ");

        output.write(
            `\n${colours.yellow("approval required")}\n` +
            `  agent : ${evaluation.agent}\n` +
            `  tool  : ${colours.bold(evaluation.tool)}\n` +
            `  reason: ${evaluation.reason}\n` +
            `  args  :\n    ${indent(text.slice(0, preview))}\n` +
            (hidden ? colours.yellow(`  [${hidden} more characters — v to show all]\n`) : "")
        );

        if (!interactive) {
            output.write(colours.red("  refused (no terminal to ask: AGENT_APPROVAL=prompt needs a TTY)\n"));
            return false;
        }

        let seen = hidden === 0;

        /* a reader that keeps answering y without v is refused, not looped */
        for (let tries = 0; tries < 5; tries += 1) {

            output.write(seen ? "  allow? [y/N] " : "  allow? [v to show all / N] ");

            const answer = String(await readAnswer() || "").trim();

            if (/^v(iew)?$/i.test(answer) && !seen) {
                output.write(`    ${indent(text.slice(preview))}\n`);
                seen = true;
                continue;
            }

            if (/^y(es)?$/i.test(answer) && !seen) {
                output.write(colours.yellow("  not everything was shown yet: press v first\n"));
                continue;
            }

            const allowed = seen && /^y(es)?$/i.test(answer);
            output.write(allowed ? colours.green("  approved\n") : colours.red("  refused\n"));
            return allowed;
        }

        output.write(colours.red("  refused\n"));
        return false;
    };
}

module.exports = {
    createApprovalHandler,
    readable
};
