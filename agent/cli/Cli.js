"use strict";

const fs = require("fs");
const path = require("path");


/*
|--------------------------------------------------------------------------
| Command Line Interface
|--------------------------------------------------------------------------
|
| The runtime is configured through environment variables that are read
| when agent.js is loaded. The CLI therefore parses its options first,
| translates them into that environment, and only then loads the runtime.
|--------------------------------------------------------------------------
*/

const REPO_ROOT =
    path.resolve(__dirname, "../..");

const PACKAGE =
    require(path.join(REPO_ROOT, "package.json"));

const { parseArguments: parseCliArguments } = require("./ArgParser");
const { CommandRegistry } = require("./CommandRegistry");
const { HelpCommand } = require("./HelpCommand");
const { ServeCommand } = require("./ServeCommand");
const { resolveWebServerOptions, hasExplicitNonWebCommand, hasConfiguredPort } = require("./WebServerOptions");
const { InteractiveCommand } = require("./InteractiveCommand");
const { actionError } = require("./OutputFormatter");
const { createCliWorkflows, runOptionsFor, runOptionConflict } = require("./CliWorkflows");
const { createCliOptions } = require("./CliOptions");
const { createCliWorkspaceCommands } = require("./CliWorkspaceCommands");
const Headless = require("./HeadlessOutput");
const TerminalOutput = require("./TerminalOutput");
const settings = require("../config");


const EXIT = {
    SUCCESS: 0,
    FAILED: 1,
    USAGE: 2,
    SCHEMA: 3,
    BUDGET: 4,
    INTERRUPTED: 130
};

const { printCatalogue, runUntilDone, runDiscussion } = createCliWorkflows({
    EXIT,
    fail,
    readStdin,
    fs,
    path
});

const { applyEnvironment } = createCliOptions({
    fail,
    repoRoot: REPO_ROOT,
    fs,
    path
});

const { runMigration, runTrustCommand } = createCliWorkspaceCommands({
    EXIT,
    fail,
    fs,
    path,
    repoRoot: REPO_ROOT
});


const USAGE = `
${PACKAGE.name} ${PACKAGE.version} - hierarchical multi-agent runtime

Usage
  agent [options] [task]
  agent -i                  interactive session, keeps one conversation
  agent -s [port]           web console with a live agent tree
  agent -f task.md
  echo "review the diff" | agent

Task
  Given as an argument, with --file, or on stdin. When no task is given,
  AGENT_TASK is used.

Options
  -u, --until-done          Keep starting runs while the plan has open steps,
                            until it is complete or Ctrl-C stops it
      --max-cycles <n>      Safety limit for --until-done (default 20)
      --discussion          Run a multi-agent discussion instead of a run:
                            selected specialist personas deliberate in rounds
                            and an observer writes the final synthesis
      --personas <ids>      Comma-separated personas for --discussion,
                            e.g. security,backend,frontend
      --max-rounds <n>      Discussion round limit for --discussion (1-10,
                            default 5)
  -i, --interactive         Start a session: history is kept between tasks,
                            approvals are answered inline, Ctrl-C cancels
                            the running task instead of the session
  -s, --serve [port]        Serve the web console (default port 7777)
      --host <address>      Address to bind the console to (default 127.0.0.1)
      --allow-weak-token    Serve on a non-loopback address even with an
                            AGENT_CONSOLE_TOKEN shorter than 24 characters
  PORT=<port>               Automatically start the web console and bind 0.0.0.0
  -w, -C, --workspace <dir> Directory the agent may act in (default: cwd, or
                            <data home>/workspace when cwd is part of
                            Structured AI itself)
      --project <id>      Run inside the registered project <id>: the root
                          comes from the project registry (-w must match it
                          or be omitted), and the run becomes project-aware
      --migrate <id>      Copy the legacy .agent/ state of registered
                          project <id> into the central project store
                          (idempotent, old files are kept; with -w the id
                          is registered at that directory first)
  -f, --file <path>         Read the task from a file
  -a, --approve <mode>      auto | prompt | deny (default: prompt)
      --dry-run             Refuse anything needing approval, so nothing is changed
      --json                Print only the final JSON action on stdout
  -q, --quiet               Suppress progress output
  -v, --verbose             Show progress output (default)

  -m, --model <name>        Model for this run (session override, not saved)
  -t, --temperature <n>     Sampling temperature
      --base-url <url>      OpenAI-compatible base URL
      --api-key <key>       API key (prefer AGENT_API_KEY in the environment)
      --proxy-url <url>     Proxy for provider requests (http:// or socks5://)

      --timeout <seconds>   Wall-clock budget for the whole run
      --max-iterations <n>  Iterations per agent
      --max-agents <n>      Sub-agents a run may spawn

      --list-tools          Print the tool catalogue and exit
      --list-agents         Print the agent profiles and exit
      --list-policy         Print the policy rules and exit
      doctor, --doctor      Check this server: Node.js, git, port, folder
                            permissions, token, endpoint, memory and disk,
                            then the process sandbox (with -s/--host: the
                            port the console would use)
      init                  Write AGENTS.md (instructions for coding agents)
                            for the workspace; same as the task /init
      resume [id] [message] Continue the newest conversation a restart cut
                            off (or the newest, or the one named) with its
                            saved context; -w/--project pick where to look
      --trust               Trust the workspace (-w, --project or cwd): its
                            project file may then enable hooks and MCP auto
                            discovery; security settings always stay locked
      --untrust             Revoke the trust of the workspace
      --list-trusted        Print the trusted workspaces and exit
  -h, --help                Print this help and exit
      --version             Print the version and exit

Headless / CI
      --json-schema <file>  Validate against a JSON Schema Draft 7 file offline;
                            valid output is printed alone on stdout
      --plan                Plan only: investigate and write a plan, change
                            nothing (writes are refused by the policy)
      --goal <text>         The condition that ends the run; the final answer
                            is checked against it (GOAL_MAX_CHECKS)
      --max-cost <dollars>  Stop each run (each --until-done cycle) at this cost
      review [target]       Review a change set: diff (default), staged,
                            commit <ref>, branch <ref> [--base <b>], pr <n>
                            [--post]; exits 1 when a finding is high or worse
      mcp-serve [url]       Serve this runtime to an MCP client over stdio,
                            bridged to a running console (default
                            http://127.0.0.1:7777, or --port); the console
                            or project token comes from AGENT_CONSOLE_TOKEN

Exit codes
  0 completed        1 failed        2 usage error
  3 output does not match --json-schema
  4 budget reached (MAX_RUN_MS, --max-cost / MAX_RUN_COST_USD)
  130 interrupted

Environment
  AGENT_BASE_URL, AGENT_API_KEY, AGENT_PROXY_URL, AGENT_APPROVAL,
  WORKSPACE_ROOT, MAX_RUN_MS, MAX_CONTEXT_CHARS, MAX_TOTAL_AGENTS

Running through npm
  npm takes -w for itself and fails with "No workspaces found". Put -- first,
  or call the file directly:

    npm start -- -w /path/to/project "the task"
    node bin/agent.js -w /path/to/project "the task"
    WORKSPACE_ROOT=/path/to/project npm start "the task"
`.trim();


function fail(message) {

    process.stderr.write(
        `agent: ${message}\nTry 'agent --help'.\n`
    );

    process.exit(EXIT.USAGE);
}


function readStdin() {

    if (process.stdin.isTTY) {
        return Promise.resolve("");
    }

    return new Promise(resolve => {

        let data = "";

        process.stdin.setEncoding("utf8");

        process.stdin.on(
            "data",
            chunk => {
                data += chunk;
            }
        );

        process.stdin.on(
            "end",
            () => resolve(data)
        );

        process.stdin.on(
            "error",
            () => resolve("")
        );
    });
}


async function peekPipedStdin(timeoutMs = 30) {

    if (process.stdin.isTTY) {
        return { text: "", ended: true };
    }

    let stat = null;

    try {
        stat = fs.fstatSync(0);
    } catch {
        return { text: "", ended: true };
    }

    if (!stat || stat.isCharacterDevice()) {
        return { text: "", ended: true };
    }

    if (stat.isFile() && stat.size === 0) {
        return { text: "", ended: true };
    }

    if (!stat.isFIFO() && !stat.isFile()) {
        return { text: "", ended: true };
    }

    return await new Promise(resolve => {

        let text = "";
        let settled = false;

        const finish = ended => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            process.stdin.removeListener("data", onData);
            process.stdin.removeListener("end", onEnd);
            process.stdin.removeListener("error", onErr);
            if (!ended) {
                process.stdin.pause();
            }
            resolve({ text, ended });
        };

        const onData = chunk => {
            text += chunk;
        };

        const onEnd = () => finish(true);
        const onErr = () => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);

        process.stdin.setEncoding("utf8");
        process.stdin.on("data", onData);
        process.stdin.on("end", onEnd);
        process.stdin.on("error", onErr);
        process.stdin.resume();
    });
}


function parseArguments(argv) {

    return parseCliArguments(argv, { fail });
}

function commandRegistry() {

    return new CommandRegistry({
        help: new HelpCommand({
            usage: USAGE,
            version: PACKAGE.version
        }),
        serve: new ServeCommand({ repoRoot: REPO_ROOT }),
        interactive: new InteractiveCommand({ repoRoot: REPO_ROOT })
    });
}


async function main() {

    const options =
        parseArguments(process.argv.slice(2));

    const commands =
        commandRegistry();

    if (options.help) {
        await commands.execute("help", "help");
        process.exit(EXIT.SUCCESS);
    }

    if (options.version) {
        await commands.execute("help", "version");
        process.exit(EXIT.SUCCESS);
    }

    const conflict = runOptionConflict(options);
    if (conflict) fail(conflict);

    /*
    | P4-11: `agent mcp-serve [url]` — an MCP client starts this command; its
    | stdin/stdout carry JSON-RPC to the console's /mcp. No runtime boots
    | here, and nothing but protocol messages is written to stdout.
    */
    if (options.positional[0] === "mcp-serve") {

        const url = options.positional[1] || `http://127.0.0.1:${options.port || 7777}`;
        const token = require(path.join(REPO_ROOT, "agent", "config")).get("AGENT_CONSOLE_TOKEN") || "";

        if (!token) {
            fail("mcp-serve needs the console's token, or a project token, in AGENT_CONSOLE_TOKEN");
        }

        try {
            new URL(url);
        } catch {
            fail(`mcp-serve: "${url}" is not a URL`);
        }

        await require(path.join(REPO_ROOT, "agent", "mcp", "McpServerHost")).runStdioBridge({ url, token });

        process.exit(EXIT.SUCCESS);
    }

    if (options.doctor) {

        if (options.positional.length > 0) {
            fail("doctor does not accept a task");
        }

        /* P1-08: the server checks first, then the sandbox in detail */
        try {
            resolveWebServerOptions(options);
        } catch (error) {
            fail(error.message);
        }

        const serverDoctor =
            require(path.join(REPO_ROOT, "agent", "cli", "ServerDoctor"));
        const server = await serverDoctor.diagnose({
            host: options.host,
            port: options.port,
            explicitPort: options.port !== undefined,
            workspace: options.workspace
        });

        process.stdout.write(`${serverDoctor.formatReport(server)}\n`);

        const doctor =
            require(path.join(REPO_ROOT, "agent", "tools", "process", "SandboxDoctor"));
        const report = doctor.diagnose();

        process.stdout.write(doctor.formatReport(report));
        process.exit(report.ok && server.ok ? EXIT.SUCCESS : EXIT.FAILED);
    }

    let preloadedStdin = null;

    try {
        const shouldCheckStdin =
            !options.serve &&
            !hasExplicitNonWebCommand(options, process.env) &&
            hasConfiguredPort(process.env);

        if (shouldCheckStdin) {
            preloadedStdin = await peekPipedStdin();
        }

        resolveWebServerOptions(options, process.env, {
            pipedStdin: Boolean(preloadedStdin && preloadedStdin.text.trim())
        });
    } catch (error) {
        fail(error.message);
    }

    if (
        (options.interactive || options.serve) &&
        !options.approve &&
        !options.dryRun &&
        settings.sourceOf("AGENT_APPROVAL") === "default"
    ) {

        /*
        | A session has a human at the keyboard, so the safe default is
        | to ask rather than to approve silently.
        */

        options.approve = "prompt";
    }

    const flags =
        applyEnvironment(options);
    const sessionKeys = new Set(settings.useInvocation(flags));

    if (
        options.trust ||
        options.untrust ||
        options.listTrusted
    ) {

        runTrustCommand(options, flags);

    }

    /* گام ۳ migration is handled before the runtime is loaded: it only
       needs the registry and the two data roots. */
    if (options.migrate) {

        runMigration(options.migrate, options);

    }

    if (
        !options.interactive &&
        !options.serve &&
        !options.untilDone
    ) {

        /*
        | A single run is abandoned on interrupt. A session installs its
        | own handler instead, so Ctrl-C only cancels the running task.
        */

        process.on(
            "SIGINT",
            () => {

                process.stderr.write("\nagent: interrupted\n");

                process.exit(EXIT.INTERRUPTED);
            }
        );
    }

    const listing =
        options.listTools ||
        options.listAgents ||
        options.listPolicy;

    /*
    | The runtime is loaded only after the environment is in place.
    */

    const runtime =
        require(path.join(REPO_ROOT, "agent", "agent.js"));

    /*
    | The workspace remembers how it was tuned. Load its settings into
    | the project layer, below this invocation's explicit tuning flags.
    */

    const opened =
        runtime.openProject(options.project || null);

    /*
    | A flag is applied on top of the project file, and marked as
    | belonging to this run so it is never written back: --quiet once
    | should not make the workspace quiet for ever.
    */

    runtime.project.sessionOnly(Object.keys(flags));

    for (const [key, value] of Object.entries(flags)) {

        if (sessionKeys.has(key)) continue;

        try {

            runtime.settings.set(key, value);

        } catch {

            /* fixed at startup, such as the workspace root */
        }
    }

    /* --model is a session-scoped override: highest precedence for this
       process only, never persisted to settings or the project file. */
    if (options.model) {

        runtime.setModelOverride(options.model);
    }

    if (
        opened.applied.length > 0 &&
        !options.quiet
    ) {

        process.stderr.write(
            `project: applied ${
                opened.applied.length
            } saved setting(s) from ${opened.path}\n`
        );
    }

    for (const skipped of opened.skipped) {

        process.stderr.write(
            `project: ignored ${skipped.key} (${skipped.reason})\n`
        );
    }

    /*
    | P0-1: a project file is workspace input. What it may not change is
    | refused, and the operator is told, never silently obeyed.
    */
    for (const refused of opened.blocked || []) {

        process.stderr.write(
            `project: refused ${refused.key} from ${opened.path} (${refused.reason})\n`
        );
    }

    const untrusted =
        (opened.blocked || [])
            .filter(refused => refused.reason === "workspace is not trusted")
            .map(refused => refused.key);

    if (untrusted.length > 0) {

        process.stderr.write(
            `project: to apply ${untrusted.join(", ")}, trust this workspace: ` +
            `agent --trust -w ${opened.workspace_root || "<dir>"}\n`
        );
    }

    if (listing) {

        printCatalogue(runtime, options);

        process.exit(EXIT.SUCCESS);
    }

    if (options.serve) {

        await commands.execute("serve", runtime, options);
        return;
    }

    if (options.interactive) {

        if (options.json) {
            fail("--json cannot be combined with --interactive");
        }

        const code =
            await commands.execute("interactive", runtime, options);

        process.exit(code);
    }

    if (options.discussion) {

        const code =
            await runDiscussion(runtime, options);

        process.exit(code);
    }

    if (options.review) {

        const { runReview } = require("./ReviewCommand");
        const code = await runReview(runtime, options, { EXIT });

        await runtime.application.lifecycle.shutdown({
            tools: require(path.join(REPO_ROOT, "agent", "tools")),
            eventstore: runtime.eventstore
        });

        process.exit(code);
    }

    if (options.resume) {

        const { runResume } = require("./ResumeCommand");
        const result = await runResume(runtime, options, { fail });

        await runtime.application.lifecycle.shutdown({
            tools: require(path.join(REPO_ROOT, "agent", "tools")),
            eventstore: runtime.eventstore
        });

        process.exit(result.error ? EXIT.FAILED : EXIT.SUCCESS);
    }

    /* ---------------------------------------------------------------- */

    let task =
        options.positional.join(" ").trim();

    if (options.file) {

        const resolved =
            path.resolve(options.file);

        if (!fs.existsSync(resolved)) {
            fail(`task file not found: ${options.file}`);
        }

        task =
            fs.readFileSync(resolved, "utf8").trim();
    }

    if (!task) {

        const remainder =
            preloadedStdin && preloadedStdin.ended
                ? ""
                : await readStdin();

        const piped =
            (`${preloadedStdin ? preloadedStdin.text : ""}${remainder}`).trim();

        if (piped) {
            task = piped;
        }
    }

    /* P3-07: the output contract travels with the task */
    let outputSchema = null;

    if (options.jsonSchema) {

        try {
            outputSchema = Headless.loadSchema(path.resolve(options.jsonSchema));
        } catch (error) {
            fail(error.message);
        }

        if (!task) {
            task = runtime.readTask().trim();
        }

        if (task) {
            task = Headless.taskWithSchema(task, outputSchema);
        }
    }

    if (task) {
        require(path.join(REPO_ROOT, "agent", "config", "ProcessEnvironment.js")).write("AGENT_TASK", task);
    }

    if (!runtime.readTask().trim()) {
        fail("no task given: pass it as an argument, on stdin, with --file, or in AGENT_TASK");
    }

    if (
        options.dryRun &&
        !options.quiet
    ) {

        process.stderr.write(
            "agent: dry run, every call that needs approval will be refused\n"
        );
    }

    /* ---------------------------------------------------------------- */

    if (options.untilDone) {

        const code =
            await runUntilDone(runtime, options, task || runtime.readTask().trim());

        await runtime.application.lifecycle.shutdown({
            tools: require(path.join(REPO_ROOT, "agent", "tools")),
            eventstore: runtime.eventstore
        });

        process.exit(code);
    }

    let action;

    try {

        action =
            await runtime.runAgent(runOptionsFor(options));

    } catch (error) {

        if (options.json) {

            process.stdout.write(
                `${JSON.stringify(actionError(error), null, 2)}\n`
            );

        } else {

            process.stderr.write(
                `\nagent: run failed\n${error.code === "RUN_LOCKED" ? error.message : error.stack || error.message}\n`
            );
        }

        await runtime.application.lifecycle.shutdown({
            tools: require(path.join(REPO_ROOT, "agent", "tools")),
            eventstore: runtime.eventstore
        });

        process.exit(
            Headless.budgetStop(error)
                ? EXIT.BUDGET
                : runtime.isRunCancelled() || /^sig/.test(String(error.cancelledReason || ""))
                    ? EXIT.INTERRUPTED
                    : EXIT.FAILED
        );
    }

    await runtime.application.lifecycle.shutdown({
        tools: require(path.join(REPO_ROOT, "agent", "tools")),
        eventstore: runtime.eventstore
    });

    if (outputSchema !== null) {

        const checked = Headless.checkOutput(action, outputSchema);

        process.stdout.write(
            `${JSON.stringify(checked.ok ? checked.value : { error: checked.error, violations: checked.violations || [], raw: checked.raw }, null, 2)}\n`
        );

        process.exit(
            Headless.budgetStop(action)
                ? EXIT.BUDGET
                : checked.ok
                    ? EXIT.SUCCESS
                    : action.error
                        ? EXIT.FAILED
                        : EXIT.SCHEMA
        );
    }

    TerminalOutput.finish(action, EXIT, { json: options.json });
}


module.exports = {
    EXIT,
    USAGE,
    fail,
    readStdin,
    parseArguments,
    applyEnvironment,
    printCatalogue,
    runUntilDone,
    runDiscussion,
    runMigration,
    main
};
