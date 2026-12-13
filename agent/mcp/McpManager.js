"use strict";

const settings = require("../config");
const events = require("../events");

const loader = require("./McpConfigLoader");
const validator = require("./McpConfigValidator");
const trust = require("./McpTrustPolicy");
const catalogue = require("./McpCatalogue");

const { McpClient, TRANSPORT_KINDS } = require("./McpConnection");
const { createMcpManagerRegistry } = require("./McpManagerRegistry");


/*
|--------------------------------------------------------------------------
| MCP Manager
|--------------------------------------------------------------------------
|
| The runtime has one manager. It owns every configured server, the
| client that talks to it, and the catalogue of tools those servers
| offer, and it is the only thing the tool layer above it needs to know
| about.
|
|   configuration ──► clients ──► catalogue ──► mcp_call / mcp__server__tool
|
| A server that is unreachable is a degraded capability, not a failed
| run: its tools disappear from the catalogue, the reason is kept, and
| everything else carries on. That rule is why almost nothing in here
| throws.
|--------------------------------------------------------------------------
*/

/*
| The project a call acts for: the delegation frame's project when a
| Sub-Agent runs for another project, otherwise the run's own. Reading only
| the run's projectId (the previous behaviour) made a child delegated to
| project B use project A's servers and trust scope.
*/
function closeClient(client) {

    if (!client || typeof client.close !== "function") {
        return Promise.resolve();
    }

    try {
        return Promise.resolve(client.close()).catch(require("../runtime/LogStore").logs.failed("mcp", `closing MCP server ${client.name} failed`));
    } catch {
        return Promise.resolve();
    }
}


function currentProject() {

    try {

        const { effectiveProject } = require("../runtime/ProjectOverride");

        return effectiveProject() || null;

    } catch {

        return null;
    }
}


function currentProjectId() {

    const project = currentProject();

    if (project) {
        return project.projectId ?? project.id ?? null;
    }

    try {

        const { runManager } = require("../runtime");

        const run =
            runManager && typeof runManager.current === "function"
                ? runManager.current()
                : null;

        return run && run.projectId ? run.projectId : null;

    } catch {

        return null;
    }
}


/* two definitions that reach the same process / endpoint the same way */
const CONTROL_ONLY = ["source", "origin", "include", "exclude", "agents", "approval", "scope", "projects", "description", "catalog", "trust"];

function sameConnection(left, right) {

    if (left.oauth || right.oauth) return false;

    const strip = config => {
        const copy = { ...config };
        for (const field of CONTROL_ONLY) delete copy[field];
        return JSON.stringify(copy);
    };

    return strip(left) === strip(right);
}


/* two definitions of one server that differ only in where they were read */
function sameServer(left, right) {

    if (left.oauth || right.oauth) return false;

    const strip = config => JSON.stringify({ ...config, source: null, origin: null });

    return strip(left) === strip(right);
}


class McpManager {

    /*
    | `boundRoot`: the workspace this manager belongs to. A manager created
    | for a project never reads another workspace's .mcp.json or caches its
    | catalogue; McpManagerRegistry keeps one instance per root.
    */
    constructor(boundRoot = null, projectId = null) {
        this.boundRoot = boundRoot;
        this.projectId = projectId;

        this.clients = new Map();

        this.problems = [];

        this.catalogue = new Map();

        this.loadedAt = null;

        this.workspaceRoot = null;

        this.discovering = null;

        this.lastDiscoveryAt = null;

        settings.bus.on("change", event => {

            if (
                event.key === "MCP_ENABLED" ||
                event.key === "MCP_SERVERS"
            ) {
                this.invalidate();
            }
        });

        /*
        | P4-01/P4-02: the user MCP file and the secret store are shared by
        | every project's manager; a change to either is picked up on the
        | next load. A client whose resolved definition did not change keeps
        | its connection (load() compares them).
        */
        const reload = () => this.invalidate();

        loader.changes.on("change", reload);
        require("../secrets/SecretStore").changes.on("change", reload);
    }


    enabled() {

        return settings.get("MCP_ENABLED") !== false;
    }


    /*
    | The configuration is read once and kept, because it is read from
    | disk and a run asks for it constantly. Anything that could change
    | it calls invalidate().
    */

    load(workspaceRoot) {

        const root =
            workspaceRoot ||
            this.boundRoot ||
            this.workspaceRoot ||
            settings.get("WORKSPACE_ROOT") ||
            process.cwd();

        if (
            this.loadedAt &&
            this.workspaceRoot === root
        ) {
            return this;
        }

        const loaded =
            loader.load(root);

        this.workspaceRoot = root;

        this.problems = loaded.problems;

        const seen = new Set();

        const overrides = require("./McpOverrides");

        for (const declared of loaded.servers) {

            /* P4-07: the operator's per-tool switches and limits */
            const definition = overrides.apply(declared);

            seen.add(definition.name);

            const existing =
                this.clients.get(definition.name);

            /*
            | A client whose definition did not change keeps its
            | connection; the alternative is restarting every sidecar
            | whenever anything is reloaded.
            */

            if (
                existing &&
                JSON.stringify(existing.config) === JSON.stringify(definition)
            ) {
                continue;
            }

            /*
            | The same server, now read from the file it was just saved to
            | (add() persisted it): only where it came from changed, so the
            | running connection is kept and told its new origin.
            */
            if (
                existing &&
                sameServer(existing.config, definition)
            ) {
                existing.config.source = definition.source;
                existing.config.origin = definition.origin;
                existing.ephemeral = false;
                continue;
            }

            /*
            | Only the switches changed (a tool turned off, an approval
            | rule, an agent limit): the connection is kept and told.
            */
            if (existing && sameConnection(existing.config, definition)) {
                Object.assign(existing.config, definition);
                existing.ephemeral = false;
                continue;
            }

            if (existing) {

                void closeClient(existing);
            }

            this.clients.set(
                definition.name,
                new McpClient(definition, this.projectId)
            );
        }

        for (const [name, client] of [...this.clients.entries()]) {

            /* a server added for this process only (persist: false) is in
               no file, and a reload must not drop it */
            if (seen.has(name) || client.ephemeral) {
                continue;
            }

            void closeClient(client);

            this.clients.delete(name);
        }

        this.loadedAt = Date.now();

        this.catalogue.clear();
        this.lastDiscoveryAt = null;

        for (const problem of this.problems) {

            events.emit("mcp:problem", { message: problem });
        }

        return this;
    }


    invalidate() {

        this.loadedAt = null;

        this.lastDiscoveryAt = null;

        this.discovering = null;

        this.catalogue.clear();
    }


    activeClients() {

        this.load();

        if (!this.enabled()) {
            return [];
        }

        return [...this.clients.values()].filter(client =>
            trust.isActive(client.config)
        );
    }


    client(name) {

        this.load();

        return this.clients.get(name) || null;
    }


    /*
    | Connecting to every configured server on the first call would make
    | the first tool call of a run pay for all of them, so discovery is
    | one bounded parallel pass whose result is cached.
    */

    async discover(options = {}) {

        if (!this.enabled()) return [];
        const projectId = options.projectId ?? currentProjectId();
        this.load();
        while (this.discovering) {
            const inflight = this.discovering;
            if (!options.force && inflight.projectId === projectId) return inflight.promise;
            await require("../runtime/BestEffort").settle(inflight.promise);
        }
        if (!options.force && this.lastDiscoveryAt && this.lastDiscoveryProjectId === projectId &&
            Date.now() - this.lastDiscoveryAt < (settings.get("MCP_DISCOVERY_TTL_MS") || 300000)) {
            return [...this.catalogue.values()];
        }
        const flight = { projectId };
        this.discovering = flight;
        flight.promise = this.runDiscovery({ ...options, projectId }).then(next => {
            if (this.discovering !== flight) return [];
            this.catalogue = next;
            this.lastDiscoveryAt = Date.now();
            this.lastDiscoveryProjectId = projectId;
            return [...next.values()];
        }).finally(() => {
            if (this.discovering === flight) this.discovering = null;
        });
        return flight.promise;
    }


    async runDiscovery(options) {

        const clients = this.activeClients().filter(client => trust.serverVisibleTo(client.config, options.projectId));
        const next = new Map();

        await Promise.all(
            clients.map(async client => {

                try {

                    const tools =
                        await client.listTools({ force: Boolean(options.force) });

                    for (const tool of tools) {

                        if (
                            !catalogue.matchesFilter(
                                tool.name,
                                client.config.include,
                                client.config.exclude
                            )
                        ) {
                            continue;
                        }

                        const entry =
                            catalogue.entryFromTool(client, tool);

                        next.set(entry.name, entry);
                    }

                    events.emit("mcp:connected", {
                        server: client.name,
                        transport: client.config.transport,
                        tools: tools.length
                    });

                } catch (error) {

                    events.emit("mcp:unavailable", {
                        server: client.name,
                        transport: client.config.transport,
                        error: error.message
                    });
                }
            })
        );

        return next;
    }


    /*
    | What the model is allowed to see. Discovery has to have happened
    | for this to be populated, and it deliberately does not trigger it:
    | building a prompt must not wait on a network round trip.
    */

    catalogueEntries(projectId, options = {}) {

        const entries = [...this.catalogue.values()];

        /* P4-07: a server limited to some agents is invisible to the others */
        const agent = options.agent ? String(options.agent).replace(/#\d+(?:\.\d+)?$/, "") : null;

        if (!projectId && !agent) {
            return entries;
        }

        return entries.filter(entry => {

            const client = this.clients.get(entry.server);
            const config = client ? client.config : { scope: "global" };

            if (agent && Array.isArray(config.agents) && config.agents.length > 0 && !config.agents.includes(agent)) {
                return false;
            }

            return !projectId || trust.serverVisibleTo(config, projectId);
        });
    }


    catalogueEntry(name) {

        return this.catalogue.get(name) || null;
    }


    hasTool(name) {

        return this.catalogue.has(name);
    }


    toolDeclaration(entry) {

        return catalogue.toolDeclaration(entry);
    }


    toolDeclarations(projectId, options = {}) {

        return this.catalogueEntries(projectId, options).map(
            entry => this.toolDeclaration(entry)
        );
    }


    async callTool(name, args, options = {}) {

        const parsed =
            catalogue.parseToolName(name);

        if (!parsed) {

            throw new Error(
                `"${name}" is not an MCP tool name; they look like mcp__<server>__<tool>.`
            );
        }

        return this.call(parsed.server, parsed.tool, args, options);
    }


    /*
    | The checks every use of a server makes, a tool call or a resource or
    | prompt read alike: it exists, is switched on, is trusted to start,
    | and is in scope for the active project (and, P4-07, the agent).
    */
    usableClient(serverName, options = {}) {

        if (!this.enabled()) {

            throw new Error(
                "MCP is disabled (MCP_ENABLED=false)."
            );
        }

        const client =
            this.client(serverName);

        if (!client) {

            const known =
                this.activeClients().map(item => item.name);

            throw new Error(
                `There is no MCP server called "${serverName}".${
                    known.length
                        ? ` Configured servers: ${known.sort().join(", ")}.`
                        : " No MCP servers are configured."
                }`
            );
        }

        if (client.config.enabled === false) {

            throw new Error(
                `MCP server "${serverName}" is disabled.`
            );
        }

        /*
        | P0-2 (C2): a stdio server declared by the repository (.mcp.json,
        | .agent/mcp.json) is not started unless the operator opted in with
        | MCP_TRUST_PROJECT_CONFIG. activeClients() already hid it from the
        | catalogue, but a gateway call (mcp_call) reached it by name.
        */
        if (!trust.isActive(client.config)) {

            throw new Error(
                `MCP server "${serverName}" comes from the repository's MCP configuration and is not started ` +
                "until the operator trusts this folder (workspace trust) or all project MCP configuration (MCP_TRUST_PROJECT_CONFIG=true)."
            );
        }

        const projectId =
            options.projectId || currentProjectId();

        if (
            !trust.serverVisibleTo(client.config, projectId)
        ) {

            throw new Error(
                `MCP server "${serverName}" is not in scope for project ${projectId}.`
            );
        }

        const agent =
            options.agent ? String(options.agent).replace(/#\d+(?:\.\d+)?$/, "") : null;

        if (
            agent &&
            agent !== "web_console" &&
            Array.isArray(client.config.agents) &&
            client.config.agents.length > 0 &&
            !client.config.agents.includes(agent)
        ) {

            throw new Error(
                `MCP server "${serverName}" is limited to ${client.config.agents.join(", ")}.`
            );
        }

        return client;
    }


    async call(serverName, tool, args, options = {}) {

        const client =
            this.usableClient(serverName, options);

        if (
            !catalogue.matchesFilter(
                tool,
                client.config.include,
                client.config.exclude
            )
        ) {

            throw new Error(
                `Tool "${tool}" is filtered out of MCP server "${serverName}" by its configuration.`
            );
        }

        const startedAt = Date.now();

        events.emit("mcp:call", {
            server: serverName,
            tool
        });

        try {

            /* pictures go to the image channel, a placeholder stays (P3-01) */
            const result =
                require("../runtime/ImageChannel").channel.extract(
                    await client.callTool(tool, args, {
                        timeoutMs:
                            options.timeoutMs ||
                            settings.get("MCP_CALL_TIMEOUT_MS") ||
                            undefined
                    }),
                    { source: `${serverName}/${tool}` }
                );

            events.emit("mcp:result", {
                server: serverName,
                tool,
                duration_ms: Date.now() - startedAt,
                ok: true
            });

            return result;

        } catch (error) {

            events.emit("mcp:result", {
                server: serverName,
                tool,
                duration_ms: Date.now() - startedAt,
                ok: false,
                error: error.message
            });

            throw error;
        }
    }


    /*
    | Adding a server at runtime is how the console and mcp_add work.
    | The connection is proved before the server is kept, because a
    | server that was never reachable is a typo, not a capability.
    */

    async add(name, definition, options = {}) {

        this.load();

        /*
        | options.secrets: false for a server the agent adds (mcp_add), so a
        | ${secret:NAME} reference is refused instead of resolved.
        */
        const normalized =
            validator.normalizeOne(
                name,
                definition,
                this.workspaceRoot,
                { secrets: options.secrets !== false }
            );

        /*
        | What is written back keeps ${secret:NAME} as a reference, so a
        | stored token never lands in a file. Such a server belongs in the
        | user file: a repository file may not reference the store.
        */
        const references =
            require("../secrets/SecretStore").referencesIn(definition);

        const persistable =
            references.size > 0
                ? validator.normalizeOne(
                    name,
                    definition,
                    this.workspaceRoot,
                    { secrets: true, expandSecrets: false }
                )
                : normalized;

        const target =
            options.target || (references.size > 0 ? "user" : "workspace");

        if (!trust.isActive(normalized) || !trust.serverVisibleTo(normalized, options.projectId ?? currentProjectId())) {
            throw new Error(`MCP server "${normalized.name}" is not trusted or not in this project's scope.`);
        }
        const previous = this.clients.get(normalized.name);

        const client =
            new McpClient(normalized, this.projectId);

        try {

            await client.ensureReady();

            await client.listTools({ force: true });

        } catch (error) {

            await closeClient(client);

            throw new Error(
                `MCP server "${normalized.name}" could not be reached: ${error.message}`
            );
        }

        if (previous) {

            await closeClient(previous);
        }

        client.ephemeral = options.persist === false;

        this.clients.set(normalized.name, client);

        let persistedTo = null;

        if (options.persist !== false) {

            try {

                persistedTo =
                    loader.persist(
                        this.workspaceRoot || this.boundRoot,
                        persistable,
                        { target }
                    );

            } catch (error) {

                this.problems.push(
                    `"${normalized.name}" was connected but not saved: ${error.message}`
                );
            }
        }

        this.lastDiscoveryAt = null;

        await this.discover({ force: true, projectId: options.projectId });

        events.emit("mcp:added", {
            server: normalized.name,
            transport: normalized.transport,
            persisted: Boolean(persistedTo)
        });

        return {
            config: normalized,
            client,
            persisted_to: persistedTo
        };
    }


    async remove(name, options = {}) {

        this.load();

        const client =
            this.clients.get(name);

        if (client) {

            await closeClient(client);

            this.clients.delete(name);
        }

        let forgotten = false;

        if (options.persist !== false) {

            try {

                forgotten = loader.forget(this.workspaceRoot || this.boundRoot, name);

            } catch (error) {
                /* the file is not writable; the server is still gone for this run */
                require("../runtime/LogStore").logs.warn("mcp", `could not remove the server from its configuration file: ${error && error.message}`); /* plan D9 */
            }
        }

        for (const key of [...this.catalogue.keys()]) {

            const parsed = catalogue.parseToolName(key);

            if (parsed && parsed.server === name) {
                this.catalogue.delete(key);
            }
        }

        events.emit("mcp:removed", {
            server: name,
            persisted: forgotten
        });

        return {
            removed: Boolean(client),
            forgotten
        };
    }


    setEnabled(name, enabled) {

        const client =
            this.client(name);

        if (!client) {
            return false;
        }

        client.config.enabled = enabled;

        if (!enabled) {

            void closeClient(client);

            for (const key of [...this.catalogue.keys()]) {

                const parsed = catalogue.parseToolName(key);

                if (parsed && parsed.server === name) {
                    this.catalogue.delete(key);
                }
            }
        }

        this.lastDiscoveryAt = null;

        return true;
    }


    status() {

        this.load();

        return {
            enabled:
                this.enabled(),

            workspace_root:
                this.workspaceRoot,

            transports:
                TRANSPORT_KINDS,

            discovered_at:
                this.lastDiscoveryAt,

            tool_count:
                this.catalogue.size,

            servers:
                [...this.clients.values()].map(
                    client => client.describe()
                ),

            problems:
                [...this.problems]
        };
    }


    /*
    | Nothing from one run may leak into the next, but a stdio sidecar
    | that is already warm should survive: only the catalogue is aged
    | out, and the servers stay where they are.
    */

    startRunScope() {

        this.load();

        this.lastDiscoveryAt = null;

        return {
            enabled:
                this.enabled(),

            servers:
                this.activeClients().map(client => ({
                    name: client.name,
                    transport: client.config.transport,
                    state: client.state
                })),

            problems:
                this.problems.length
        };
    }


    async shutdown() {

        /*
        | Not every entry in this map is guaranteed to be an McpClient:
        | tests inject doubles (`manager.clients.set(name, { config })`) and
        | callers may register a server whose definition never produced a
        | connection. Calling `client.close()` on such an entry throws a
        | TypeError *synchronously* inside this async function, which turns a
        | shutdown into an unhandled rejection — fatal on Node 18, silently
        | swallowed on Node 22, so the same teardown crashed CI only on some
        | runtimes (project-api teardown). Skip entries that cannot close.
        */
        const closing =
            [...this.clients.values()].map(
                client =>
                    closeClient(client)
            );

        this.clients.clear();

        this.catalogue.clear();

        this.loadedAt = null;

        this.lastDiscoveryAt = null;

        await Promise.all(closing);
    }
}


/*
|--------------------------------------------------------------------------
| Project-scoped managers
|--------------------------------------------------------------------------
|
| One McpManager per workspace root. `manager` (exported below) is a facade
| that forwards every call to the manager of the ACTIVE project - the
| delegation frame's project if there is one, otherwise the run's project,
| otherwise the process workspace (the synthetic default project's root, the
| one documented fallback). A project without a workspace root is a loud
| error: guessing "the first workspace" is what mixed two projects' servers.
|--------------------------------------------------------------------------
*/

const {
    manager,
    McpManagerRegistry,
    managerRegistry
} = createMcpManagerRegistry({
    McpManager,
    settings,
    currentProject
});


module.exports = {
    manager,
    McpManagerRegistry,
    managerRegistry,
    McpManager,
    toolName: catalogue.toolName,
    parseToolName: catalogue.parseToolName,
    NAMESPACE_PREFIX: catalogue.NAMESPACE_PREFIX,
    NAMESPACE_SEPARATOR: catalogue.NAMESPACE_SEPARATOR
};
