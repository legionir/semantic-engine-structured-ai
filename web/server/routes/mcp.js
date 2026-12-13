"use strict";

/*
|--------------------------------------------------------------------------
| MCP routes
|--------------------------------------------------------------------------
|
| Reading and saving the MCP config, listing, connecting, removing and
| enabling MCP servers.
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes, so the next group gets it.
*/

const core = require("../../../agent");
const path = require("path");
const { createHash } = require("node:crypto");
const fs = require("fs");
const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");
const { maskDeep } = core.EventRedactor;
const workspaceTools = core.McpWorkspaceTools;


function readConfig(file) {

    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    const revision = createHash("sha256").update(JSON.stringify([file, text])).digest("hex");
    return { text: text ?? `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`, revision };
}


module.exports = async function McpRoutes(shared, request) {

    const {
        runtime,
        toolRuntime
    } = shared;

    const {
        pathname,
        req,
        requireAdmin,
        requireUnscoped,
        res,
        url
    } = request;

    /* ----------------------------------------------- mcp */

    if (
        pathname === "/api/mcp/config" &&
        req.method === "GET"
    ) {
        if (requireAdmin()) return true;

        const manager = toolRuntime.mcp._manager;
        manager.load();
        const loader = core.McpConfigLoader;
        /* P4-02: ?target=user is the operator's own file in the data home */
        const target = url.searchParams.get("target") === "user" ? "user" : "workspace";
        const file = target === "user" ? loader.userFile() : loader.workspaceFile(manager.workspaceRoot);
        sendJson(res, 200, { ...readConfig(file), path: file, target });
        return true;
    }

    if (
        pathname === "/api/mcp/config" &&
        req.method === "PUT"
    ) {
        if (requireAdmin()) return true;

        if (runtime.settings.get("MCP_ALLOW_RUNTIME_ADD") === false) {
            sendJson(res, 403, { error: "runtime MCP server management is disabled" });
            return true;
        }

        try {
            const body = await readBody(req);
            const text = typeof body.text === "string" ? body.text : "";
            const document = JSON.parse(text);
            if (!document || typeof document !== "object" || Array.isArray(document)) {
                throw new Error("MCP config must be a JSON object");
            }

            const loader = core.McpConfigLoader;
            const validator = core.McpConfigValidator;
            const manager = toolRuntime.mcp._manager;
            manager.load();
            const root = manager.workspaceRoot;
            const queryTarget = url.searchParams.get("target");
            const target = body.target;
            if (!["user", "workspace"].includes(target) || (queryTarget !== null && queryTarget !== target)) {
                throw Object.assign(new Error("MCP config target must match the original editor destination"), { status: 400 });
            }
            if (typeof body.revision !== "string" || !body.revision) {
                throw Object.assign(new Error("reload the MCP config before saving"), { status: 428 });
            }
            const file = target === "user" ? loader.userFile() : loader.workspaceFile(root);
            const snapshot = readConfig(file);
            const checkRevision = revision => {
                if (revision !== body.revision) {
                    throw Object.assign(new Error("MCP config changed; reload it before saving"), { status: 409 });
                }
            };
            checkRevision(snapshot.revision);

            /* P4-01: a repository file may never reference the secret store */
            if (
                target === "workspace" &&
                core.SecretStore.referencesIn(document).size > 0
            ) {
                throw new Error(
                    "${secret:NAME} references are not allowed in the workspace file (.agent/mcp.json), which the agent can edit; " +
                    "save them in the user MCP config instead"
                );
            }
            const container = document.mcpServers || document.mcp_servers || document.servers;
            if (!container || typeof container !== "object" || Array.isArray(container)) {
                throw new Error('MCP config must contain an object under "mcpServers"');
            }

            const entries = loader.entriesOf(document);
            const normalized = new Map();
            /* entriesOf() skips entries that are not objects; check what will be written */
            for (const [name, definition] of Object.entries(container)) {
                if (typeof name !== "string" || !definition || typeof definition !== "object" || Array.isArray(definition)) {
                    throw new Error("each MCP server must have a name and an object definition");
                }
                const checked = validator.normalizeOne(name, definition, root);
                normalized.set(name, checked);
            }

            const previousDocument = JSON.parse(snapshot.text);
            const previousEntries = new Map(loader.entriesOf(previousDocument));
            for (const [name, definition] of entries) {
                const previous = previousEntries.get(name);
                if (!previous || JSON.stringify(previous) !== JSON.stringify(definition)) {
                    await runtime.policyEngine.enforce("mcp_add", { name, ...definition }, "web_console");
                }
            }
            for (const name of previousEntries.keys()) {
                if (!normalized.has(name)) {
                    await runtime.policyEngine.enforce("mcp_remove", { name }, "web_console");
                }
            }

            /* No await between the last revision check and the atomic replacement. */
            checkRevision(readConfig(file).revision);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            loader.writePrivateFile(file, `${JSON.stringify(document, null, 2)}\n`);
            const { revision } = readConfig(file);
            if (target === "user") {
                loader.changes.emit("change", { file });
            }
            manager.invalidate();
            manager.load();
            await toolRuntime.discoverMcpTools({ force: true }).catch(core.LogStore.logs.failed("mcp", "MCP discovery failed"));

            sendJson(res, 200, { ok: true, path: file, target, revision });
        } catch (error) {
            sendJson(res, error.status || 400, { error: error.message || "invalid MCP config" });
        }
        return true;
    }

    if (
        pathname === "/api/mcp" &&
        req.method === "GET"
    ) {

        if (requireUnscoped("project:read")) {
            return true;
        }

        if (url.searchParams.get("refresh") === "1") {

            await toolRuntime
                .discoverMcpTools({ force: true })
                .catch(core.LogStore.logs.failed("mcp", "MCP discovery failed"));
        }

        const manager =
            toolRuntime.mcp._manager;

        /* P4-01: an argument, URL or error that carries a stored secret
           is masked by value before it leaves the server */
        /* the Connect tab: what an external agent at /mcp is offered */
        const serveLevel = workspaceTools.level(runtime.settings.get("MCP_SERVE_WORKSPACE_TOOLS"));
        const offered = new Set(workspaceTools.offered(serveLevel));

        sendJson(res, 200, maskDeep({
            ...manager.status(),

            serve: {
                enabled: runtime.settings.get("MCP_SERVE_ENABLED") !== false,
                path: `${req.basePath || ""}/mcp`, /* under a proxy sub-path too */
                workspace: serveLevel,
                groups: Object.fromEntries(Object.entries(workspaceTools.GROUPS).map(([group, names]) => [group, names.filter(name => offered.has(name))]))
            },

            tools:
                manager.catalogueEntries().map(entry => ({
                    name: entry.name,
                    server: entry.server,
                    tool: entry.tool,
                    description: entry.description
                }))
        }));

        return true;
    }

    if (
        pathname === "/api/mcp" &&
        req.method === "POST"
    ) {

        if (requireAdmin()) {
            return true;
        }

        const body =
            await readBody(req);

        if (runtime.settings.get("MCP_ALLOW_RUNTIME_ADD") === false) {
            sendJson(res, 403, {
                error: "runtime MCP server management is disabled"
            });
            return true;
        }

        try {

            // Normalize UI payload to config shape
            // UI may send command_args (old) or args (new), and env as object
            const normalizedBody = {
                ...body,
                name: body.name,
                transport: body.transport,
                command: body.command,
                args: body.args || body.command_args,
                env: body.env,
                url: body.url,
                token: body.token,
                headers: body.headers,
                cwd: body.cwd,
                trust: body.trust,
                include: body.include,
                exclude: body.exclude
            };

            await runtime.policyEngine.enforce(
                "mcp_add",
                normalizedBody,
                "web_console"
            );

            const added =
                await toolRuntime.mcp._manager.add(
                    normalizedBody.name,
                    normalizedBody,
                    { persist: body.persist !== false }
                );

            sendJson(res, 200, {
                ok: true,
                server: added.config.name,
                transport: added.config.transport,
                persisted_to: added.persisted_to
            });

        } catch (error) {

            sendJson(res, 400, {
                error: error.message
            });
        }

        return true;
    }

    if (
        pathname.startsWith("/api/mcp/") &&
        req.method === "DELETE"
    ) {

        if (requireAdmin()) {
            return true;
        }

        const rawName = pathname.slice("/api/mcp/".length);
        if (!rawName || rawName.includes("/")) {
            return false;
        }

        const name = decodeURIComponent(rawName);

        if (runtime.settings.get("MCP_ALLOW_RUNTIME_ADD") === false) {
            sendJson(res, 403, {
                error: "runtime MCP server management is disabled"
            });
            return true;
        }

        try {
            await runtime.policyEngine.enforce(
                "mcp_remove",
                { name },
                "web_console"
            );
        } catch (error) {
            /* a refusal is the caller's answer, as for POST and PUT, not a server fault */
            sendJson(res, error.status || 400, { error: error.message });
            return true;
        }

        const removed =
            await toolRuntime.mcp._manager.remove(name);

        sendJson(res, 200, {
            ok: true,
            server: name,
            ...removed
        });

        return true;
    }

    /*
    | Toggling a server is not the same as removing it: the
    | definition stays, so it can be switched back on
    | without being typed again.
    */

    if (
        pathname.startsWith("/api/mcp/") &&
        pathname.endsWith("/enabled") &&
        req.method === "POST"
    ) {

        if (requireAdmin()) {
            return true;
        }

        const name =
            decodeURIComponent(
                pathname.slice(
                    "/api/mcp/".length,
                    pathname.length - "/enabled".length
                )
            );

        const body =
            await readBody(req);

        if (runtime.settings.get("MCP_ALLOW_RUNTIME_ADD") === false) {
            sendJson(res, 403, {
                error: "runtime MCP server management is disabled"
            });
            return true;
        }

        try {
            await runtime.policyEngine.enforce(
                "mcp_add",
                { name, enabled: body.enabled !== false },
                "web_console"
            );
        } catch (error) {
            sendJson(res, error.status || 400, { error: error.message });
            return true;
        }

        const changed =
            toolRuntime.mcp._manager.setEnabled(
                name,
                body.enabled !== false
            );

        if (!changed) {

            sendJson(res, 404, {
                error: `unknown MCP server: ${name}`
            });

            return true;
        }

        if (body.enabled !== false) {

            await toolRuntime
                .discoverMcpTools({ force: true })
                .catch(core.LogStore.logs.failed("mcp", "MCP discovery failed"));
        }

        sendJson(res, 200, {
            ok: true,
            server: name,
            enabled: body.enabled !== false
        });

        return true;
    }

    return false;
};
