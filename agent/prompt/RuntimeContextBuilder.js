/*
|--------------------------------------------------------------------------
| Runtime Context Builder
|--------------------------------------------------------------------------
|
| The dynamic runtime_context message: workspace, repository, plan,
| memory, archive, policy, endpoints, budget and MCP state. Everything
| volatile arrives through injected closures, so one instance serves
| every run and every iteration, and the module itself imports nothing
| from agent.js (EXECUTION_PLAN Phase 5, گام ۳).
|
| The built object reproduces the historical createRuntimeContext()
| field for field; only the budget/root reads are re-routed through the
| injected callbacks, which in modular mode answer for the calling run
| and its project.
|--------------------------------------------------------------------------
*/

const settings = require("../config");


/* the model copies the root it is shown; on Windows it is shown with "/",
   which every tool accepts, so no backslash has to survive JSON escaping */
function promptPath(value, platform = process.platform) {

    return platform === "win32" && typeof value === "string" ? value.replace(/\\/g, "/") : value;
}


function optionalSection(name, provider) {

    if (typeof provider !== "function") {
        return {};
    }

    const value = provider();

    return value ? { [name]: value } : {};
}


/*
| Plan P2: sections that change while a run is going (the plan, memory and
| archive sizes, git state, approvals, MCP state, path-scoped rules). They
| travel in the run_status message at the end of each request, so the
| runtime_context system message — and the whole history after it — is
| byte-identical from one request to the next and a provider's prompt cache
| covers it.
*/

const LIVE_SECTIONS = ["plan", "memory", "archive", "repository", "policy", "mcp", "run_mode", "project_rules"];


function pick(object, keys, keep) {

    return Object.fromEntries(
        Object.entries(object).filter(([key]) => keys.includes(key) === keep)
    );
}


class RuntimeContextBuilder {

    constructor(deps) {

        this.deps = deps;

    }


    build() {

        const deps = this.deps;

        return {
            ...deps.CONFIGURED_RUNTIME_OF(),

            environment:
                deps.detectEnvironment(),

            repository:
                deps.detectRepository(),

            workspace: {
                ...(deps.CONFIGURED_RUNTIME_OF().workspace || {}),

                root:
                    promptPath(deps.workspaceRoot())
            },

            /*
            | The group catalogue used to travel here as well: 2.7K
            | characters describing tools whose full schemas are already
            | in the request. Groups are how the policy reasons, not how
            | the agent calls anything, so what the agent needs is the
            | policy summary below, not the taxonomy behind it.
            */

            plan:
                deps.planSummary(),

            memory: {
                enabled:
                    settings.get("MEMORY_ENABLED") === true,

                size_chars:
                    deps.memorySizeChars(),

                chunk_chars:
                    settings.get("MEMORY_CHUNK_CHARS"),

                max_summary_calls:
                    settings.get("MEMORY_MAX_SUMMARY_CALLS"),

                summary_parallelism:
                    settings.get("MEMORY_SUMMARY_PARALLELISM")
            },

            /*
            | The agent is told how much history is retrievable,
            | otherwise it has no reason to search an archive it cannot
            | see.
            */

            archive:
                deps.archiveStats(),

            policy:
                deps.policySummary(),

            endpoints:
                deps.endpointOverview(),

            runtime: {
                workspace_root:
                    deps.workspaceRoot(),

                max_iterations:
                    settings.get("MAX_ITERATIONS"),

                max_agent_depth:
                    settings.get("MAX_AGENT_DEPTH"),

                max_parallel_tools:
                    settings.get("MAX_PARALLEL_TOOLS"),

                max_parallel_agents:
                    settings.get("MAX_PARALLEL_AGENTS"),

                max_total_agents:
                    settings.get("MAX_TOTAL_AGENTS"),

                iterations_per_agent:
                    settings.get("MAX_ITERATIONS"),

                max_run_ms:
                    settings.get("MAX_RUN_MS"),

                /* 0 means no total cap (plan P5) */
                max_request_ms:
                    settings.get("MAX_REQUEST_MS") || null,

                max_context_chars:
                    settings.get("MAX_CONTEXT_CHARS"),

                context_window_tokens:
                    settings.get("CONTEXT_WINDOW_TOKENS") || null,

                context_window_safety_fraction:
                    settings.get("CONTEXT_WINDOW_SAFETY_FRACTION"),

                /* plan P2: values that change on every request travel in
                   the run_status message after the conversation, so this
                   prefix (and the history after it) stays cacheable */
                live_status:
                    "plan, memory, archive, repository, policy, mcp, rules, run_remaining_ms and agents_remaining are in the run_status message at the end"
            },

            /*
            | Which external servers this run can reach. Named rather
            | than counted, because an agent that knows a "github"
            | server exists asks it something; one told there are two
            | servers does not.
            */

            mcp:
                deps.mcpContext(),

            /*
            | Present only when they say something, so a run without plan
            | mode, goal, cost cap or rule files keeps its prompt unchanged:
            | run_mode (roadmap P3-03, P3-05), project_rules (P3-06).
            */

            ...optionalSection("run_mode", deps.runDirectives),

            ...optionalSection("project_rules", deps.projectRules)
        };

    }


    /* The per-request counters (plan P2): sent as the last message of each
       model request, never stored in the conversation. */
    stable() {

        return pick(this.build(), LIVE_SECTIONS, false);
    }


    status() {

        const deps = this.deps;
        const spawned = deps.agentsSpawned();

        return {
            type: "run_status",
            note: "live run state, refreshed on every request (the rest of the runtime context is in the system messages); not a user message",
            ...pick(this.build(), LIVE_SECTIONS, true),
            run_remaining_ms: deps.runStartedAt()
                ? Math.max(0, deps.runRemainingMs())
                : settings.get("MAX_RUN_MS"),
            agents_spawned: spawned,
            agents_remaining: Math.max(0, settings.get("MAX_TOTAL_AGENTS") - spawned)
        };
    }


    /* Rewrites the runtime_context system message of an in-flight
       conversation in place, so every iteration sees fresh limits,
       budget and MCP state. Returns whether a message was refreshed. */
    refresh(messages) {

        for (const message of messages) {

            if (
                message.role !== "system" ||
                typeof message.content !== "string" ||
                !message.content.startsWith("{")
            ) {
                continue;
            }

            let parsed;

            try {

                parsed = JSON.parse(message.content);

            } catch {

                continue;
            }

            if (parsed.type !== "runtime_context") {
                continue;
            }

            message.content =
                JSON.stringify({
                    type: "runtime_context",

                    context: this.stable()
                });

            return true;
        }

        return false;
    }

}


module.exports = RuntimeContextBuilder;
module.exports.promptPath = promptPath;
