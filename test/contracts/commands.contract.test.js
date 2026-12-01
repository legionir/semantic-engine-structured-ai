"use strict";

/*
| Plan U7: every CLI slash command has a web equivalent (or alias) and the
| other way round, or the table says where the other surface does it.
| The command names are read from the REPL's handler and the console's
| registry, so a command added on one side without a row fails here.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const { COMMAND_TABLE, CLI_ALIASES, commandTableMarkdown } = require(path.join(REPO, "agent", "interactive", "CommandTable.js"));
const read = file => fs.readFileSync(path.join(REPO, file), "utf8");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


/* the REPL: its switch cases, plus the commands it hands to the runtime */
function cliCommands() {
    const handlers = read("agent/interactive/ReplCommandHandlers.js");
    const names = new Set([...handlers.matchAll(/case "([a-z-]+)":/g)].map(match => match[1]));
    names.add("init");
    names.add("skill");
    for (const alias of Object.keys(CLI_ALIASES)) names.add(alias);
    return names;
}


/* the console: each built-in command's name and aliases */
function webCommands() {
    const sources = [read("web/public/app/console.js"), read("web/public/app/skills-controller.js")];
    const primary = new Set();
    const all = new Set();
    for (const source of sources) {
        for (const match of source.matchAll(/name: "([a-z-]+)"(?:,\s*aliases: \[([^\]]*)\])?/g)) {
            primary.add(match[1]);
            all.add(match[1]);
            for (const alias of (match[2] || "").matchAll(/"([a-z-]+)"/g)) all.add(alias[1]);
        }
    }
    return { primary, all };
}


test("every CLI command and every web command has a row", () => {

    const cli = cliCommands();
    const web = webCommands();
    const rowCli = new Set(COMMAND_TABLE.filter(row => row.cli).flatMap(row => [row.cli, ...(row.aliases || [])]));
    const rowWeb = new Set(COMMAND_TABLE.filter(row => row.web).map(row => row.web));

    for (const name of cli) {
        assert.ok(rowCli.has(name) || CLI_ALIASES[name], `CLI /${name} has no row in CommandTable.js`);
    }
    for (const name of web.primary) {
        assert.ok(rowWeb.has(name), `web /${name} has no row in CommandTable.js`);
    }
});


test("a shared command answers to both names on both surfaces", () => {

    const cli = cliCommands();
    const web = webCommands();

    for (const row of COMMAND_TABLE) {
        if (row.cli && row.web) {
            assert.ok(web.all.has(row.cli), `the web console does not accept /${row.cli}`);
            assert.ok(cli.has(row.web), `the CLI does not accept /${row.web}`);
            for (const alias of row.aliases || []) {
                assert.ok(web.all.has(alias), `the web console does not accept /${alias}`);
                assert.ok(cli.has(alias), `the CLI does not accept /${alias}`);
            }
        } else {
            assert.ok(row.note, `/${row.cli || row.web} exists on one side only: the row must say where the other does it`);
            if (row.cli) assert.ok(cli.has(row.cli), `the CLI has no /${row.cli}`);
            if (row.web) assert.ok(web.all.has(row.web), `the web console has no /${row.web}`);
        }
    }
});


test("the REPL resolves the web names to its own commands", async () => {

    const { createReplCommandHandlers } = require(path.join(REPO, "agent", "interactive", "ReplCommandHandlers.js"));
    const { COMMANDS, splitCommand } = require(path.join(REPO, "agent", "interactive", "ReplCommands.js"));
    const written = [];
    const original = process.stdout.write;
    process.stdout.write = chunk => {
        written.push(String(chunk));
        return true;
    };
    try {
        const colours = new Proxy({}, { get: () => text => text });
        const { handleCommand } = createReplCommandHandlers({
            runtime: { activeModel: () => "m" }, options: {}, session: { history: [] }, rl: { close() {} },
            context: {}, toolRuntime: {}, colours, COMMANDS, splitCommand, fs, path
        });
        await handleCommand("/commands");
        assert.ok(written.join("").includes("/help, /commands"), "/commands shows the help");
    } finally {
        process.stdout.write = original;
    }
    assert.match(COMMANDS, /\/approve, \/mode/);
    assert.match(COMMANDS, /\/model, \/llm/);
});


test("docs/commands.md is the table", () => {

    const doc = read("docs/commands.md");
    const table = doc.split("<!-- commands:start -->")[1].split("<!-- commands:end -->")[0].trim();
    assert.equal(table, commandTableMarkdown(), "regenerate docs/commands.md from CommandTable.js");
});


(async () => {
    let failed = 0;
    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`ok - ${name}`);
        } catch (error) {
            failed++;
            console.log(`not ok - ${name}\n  ${error.message}`);
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
