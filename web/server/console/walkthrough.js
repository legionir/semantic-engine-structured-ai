"use strict";

/*
|--------------------------------------------------------------------------
| Walkthrough (roadmap P5-03)
|--------------------------------------------------------------------------
|
| What a turn checked, collected from its tool calls as they end, so the
| end-of-turn report can say more than which files changed:
|
|   - the commands it ran, each with its exit code and time, a test run
|     (npm test, pytest, go test, ...) marked as such;
|   - the images MCP tools returned (screenshots), counted per tool.
|
| Kept per turn (turn_id, which every tool:end carries; a default-project
| turn's project id differs from the console's) and handed over once, by
| take(), when the turn's report is written; older turns left behind (a
| run that failed before its report) are dropped past LIMITS.turns. The changed files are not repeated here:
| the git report and the answer's Changes line already show them.
*/

const LIMITS = Object.freeze({ commands: 30, command: 200, turns: 50 });

const COMMAND_TOOLS = new Set(["terminal_exec", "process_start"]);

const TEST_COMMAND = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|npx\s+(?:jest|vitest|mocha|playwright\s+test)|pytest|jest|vitest|mocha|go\s+test|cargo\s+(?:test|nextest)|mvn\s+(?:-\S+\s+)*test|gradlew?\s+test|phpunit|rspec|make\s+(?:test|check)|dotnet\s+test|ctest|tox|node\s+--test|python\d?\s+-m\s+(?:pytest|unittest))\b/;


function commandOf(args) {

    const value = args && (args.command ?? args.cmd);

    if (Array.isArray(value)) return value.join(" ");

    return typeof value === "string" ? value : "";
}


/* how many images an MCP result carried (screenshots, charts) */
function imagesIn(result) {

    const content = result && typeof result === "object" ? result.content : null;

    return Array.isArray(content) ? content.filter(item => item && item.type === "image").length : 0;
}


module.exports = function createWalkthrough(bus) {

    const turns = new Map();

    const entry = key => {
        if (!turns.has(key)) {
            turns.set(key, { commands: [], images: new Map(), tools: 0 });
            if (turns.size > LIMITS.turns) turns.delete(turns.keys().next().value);
        }
        return turns.get(key);
    };

    bus.on("tool:end", event => {

        const turn = entry(event.turn_id || "");
        const name = String(event.name || "");

        turn.tools++;

        if (COMMAND_TOOLS.has(name)) {

            const command = commandOf(event.arguments).trim();

            if (command && turn.commands.length < LIMITS.commands) {
                turn.commands.push({
                    command: command.length > LIMITS.command ? `${command.slice(0, LIMITS.command)}…` : command,
                    exit_code: typeof event.exit_code === "number" ? event.exit_code : null,
                    ok: event.success !== false && (typeof event.exit_code !== "number" || event.exit_code === 0),
                    test: TEST_COMMAND.test(command),
                    background: name === "process_start",
                    duration_ms: event.duration_ms ?? null
                });
            }
        }

        const images = name.startsWith("mcp__") || name === "mcp_call" ? imagesIn(event.result) : 0;

        if (images) turn.images.set(name, (turn.images.get(name) || 0) + images);
    });


    /* the turn's checks, once; null when it ran no command and got no image */
    function take(turnId) {

        const key = turnId || "";
        const turn = turns.get(key);

        turns.delete(key);

        if (!turn || (turn.commands.length === 0 && turn.images.size === 0)) return null;

        const tests = turn.commands.filter(item => item.test && !item.background);

        return {
            commands: turn.commands,
            tests: { passed: tests.filter(item => item.ok).length, failed: tests.filter(item => !item.ok).length },
            images: [...turn.images].map(([tool, count]) => ({ tool, count })),
            tools: turn.tools
        };
    }


    /* one line for the transcript and the session file */
    function summary(walk) {

        const parts = [`${walk.commands.length} command${walk.commands.length === 1 ? "" : "s"}`];

        if (walk.tests.passed + walk.tests.failed) parts.push(`tests: ${walk.tests.passed} passed, ${walk.tests.failed} failed`);

        const images = walk.images.reduce((sum, item) => sum + item.count, 0);

        if (images) parts.push(`${images} screenshot${images === 1 ? "" : "s"}`);

        return parts.join(" · ");
    }

    return { take, summary };
};
