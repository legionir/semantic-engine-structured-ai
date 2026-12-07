"use strict";

/*
|--------------------------------------------------------------------------
| Slash commands: the CLI and the web console side by side (plan U7)
|--------------------------------------------------------------------------
|
| One row per command. A row with both sides is the same command: each
| surface accepts the other's name as an alias, so "/mode auto" works in
| the terminal and "/approve auto" in the browser. A row with one side
| says where the other surface does it instead. docs/commands.md is drawn
| from this table and test/contracts/commands.contract.test.js keeps the
| table, the REPL and the console in step.
|--------------------------------------------------------------------------
*/

const COMMAND_TABLE = Object.freeze([
    { cli: "help", web: "help", aliases: ["commands"] },
    { cli: "clear", web: "clear", aliases: ["new"] },
    { cli: "history", web: "history" },
    { cli: "approve", web: "mode", note: "the web's mode also takes plan" },
    { cli: "model", web: "llm", note: "the web opens the provider and model settings" },
    { cli: "init", web: "init" },
    { cli: "skill", web: "skill", note: "the web also opens the Skills panel with /skills" },
    { cli: "exit", aliases: ["quit"], note: "web: close the tab" },
    { cli: "workspace", note: "web: shown in the header" },
    { cli: "limits", note: "web: /settings" },
    { cli: "stats", note: "web: /system" },
    { cli: "tools", note: "web: /settings (tool groups)" },
    { cli: "agents", note: "web: /settings (agents)" },
    { cli: "policy", note: "web: /settings (policy)" },
    { cli: "save", note: "web: Copy under the answer" },
    { web: "stop", aliases: ["cancel"], note: "CLI: Ctrl-C" },
    { web: "palette", note: "CLI: /help" },
    { web: "execution", note: "CLI: printed while the task runs" },
    { web: "events", note: "CLI: printed while the task runs (AGENT_VERBOSE)" },
    { web: "plan", note: "CLI: the plan tools' output" },
    { web: "settings", note: "CLI: environment variables or .env" },
    { web: "mcp", note: "CLI: agent mcp" },
    { web: "logs", note: "CLI: the log files under the data directory" },
    { web: "usage", aliases: ["tokens"], note: "CLI: the usage/*.jsonl files under the data directory" },
    { web: "system", note: "CLI: /stats" },
    { web: "terminal", aliases: ["term", "sh"], note: "CLI: it is the terminal" },
    { web: "files", note: "CLI: the shell" },
    { web: "processes", aliases: ["ps"], note: "CLI: the shell" },
    { web: "preview", aliases: ["open", "tunnel"], note: "CLI: the app's own address" },
    { web: "discussion", note: "CLI: agent discuss" },
    { web: "changes", note: "CLI: git diff" },
    { web: "review", note: "CLI: agent review" },
    { web: "projects", note: "CLI: agent projects" },
    { web: "new-project", note: "CLI: agent projects add" },
    { web: "effort", note: "CLI: --effort" },
    { web: "raw", aliases: ["markdown"], note: "CLI: always raw text" },
    { web: "templates", aliases: ["tpl", "template"], note: "CLI: paste the template" }
]);


/* a web name the REPL accepts for its own command */
const CLI_ALIASES = Object.freeze(Object.fromEntries(
    COMMAND_TABLE
        .filter(row => row.cli && row.web && row.web !== row.cli)
        .map(row => [row.web, row.cli])
        .concat(COMMAND_TABLE.filter(row => row.cli).flatMap(row => (row.aliases || []).filter(alias => alias !== "quit").map(alias => [alias, row.cli])))
));


/* the markdown table of docs/commands.md */
function commandTableMarkdown() {

    const names = (name, row) => (name ? [name, ...(row.aliases || [])].map(item => `\`/${item}\``).join(", ") : "—");

    return [
        "| CLI | Web console | Note |",
        "| --- | --- | --- |",
        ...COMMAND_TABLE.map(row => `| ${names(row.cli, row)} | ${names(row.web, row)} | ${row.note || ""} |`)
    ].join("\n");
}


module.exports = { COMMAND_TABLE, CLI_ALIASES, commandTableMarkdown };
