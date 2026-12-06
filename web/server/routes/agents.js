"use strict";

/*
|---------------------------------------------------------------------------
| Agent routes (plan phase 4, items 34/40/41)
|---------------------------------------------------------------------------
|
|   GET    /api/agents                         internal + project agents and
|                                              the personas, each with its
|                                              layer, real model and source
|   GET    /api/agents/:name                   one agent's full profile
|   PUT    /api/agents/:name                   {model?, temperature?} — the
|                                              AGENT_OVERRIDES entry (admin)
|   DELETE /api/agents/:name                   back to the default (admin)
|   POST   /api/projects/:projectId/agents     create .agent/agents/<name>.md
|   PUT    /api/projects/:projectId/agents/:name   rewrite that file
|   DELETE /api/projects/:projectId/agents/:name   remove it
|
| Reading the list needs project:read; a project token sees only its own
| project's agents (item 34, D9), never another project's and never the
| internal/persona groups. Editing an internal agent needs the admin
| token; project agent writes are scoped to that project's token. Writes
| validate before they touch the disk and report the error next to the
| field.
*/

const fs = require("fs");
const path = require("path");

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");
const {
    toolNames,
    skillNames,
    agentEntry,
    projectAgentsOf,
    readProjectAgents,
    internalAgents,
    findInternal,
    validate,
    writeAgentFile
} = require("../console/agent-records");

const INTERNAL_PATH = /^\/api\/agents(?:\/([^/]+))?$/;
const PROJECT_PATH = /^\/api\/projects\/([^/]+)\/agents(?:\/([^/]+))?$/;


module.exports = async function AgentRoutes(shared, request) {

    const { runtime } = shared;
    const { claims, pathname, refuse, req, requireAdmin, res } = request;

    const projectMatch = PROJECT_PATH.exec(pathname);

    /* ---------------------------------------------------------------- */
    /* project agents: the project token reaches its own project only    */

    if (projectMatch) {

        if (req.method !== "POST" && req.method !== "PUT" && req.method !== "DELETE") {
            return false;
        }

        const [, projectId, name] = projectMatch;
        const decision = consoleAuth.authorize(claims, { projectId, permission: "project:write" });
        if (refuse(decision)) return true;

        const found = projectAgentsOf(runtime, projectId);
        if (refuse(found.missing ? { ok: false, status: 404, error: "project not found" } : { ok: true })) return true;

        try {

            if (req.method === "POST" && !name) {

                const body = await readBody(req);
                const created = String(body.name || "").trim().toLowerCase();

                if (findInternal(runtime, created)) {
                    sendJson(res, 400, { errors: { name: "An internal agent with this name already exists." } });
                    return true;
                }

                const errors = validate(runtime, created, body);
                if (Object.keys(errors).length) {
                    sendJson(res, 400, { errors });
                    return true;
                }

                const target = path.join(found.project.rootPath, ".agent", "agents", `${created}.md`);
                if (fs.existsSync(target)) {
                    sendJson(res, 400, { errors: { name: "A project agent with this name already exists." } });
                    return true;
                }

                writeAgentFile(found.project.rootPath, created, body);
                const [entry] = readProjectAgents(runtime, found.project.rootPath)
                    .filter(agent => agent.name === created);
                sendJson(res, 201, { agent: entry });
                return true;
            }

            if (req.method === "PUT" && name) {

                const existing = readProjectAgents(runtime, found.project.rootPath)
                    .find(agent => agent.name === name);
                if (!existing) {
                    sendJson(res, 404, { error: "project agent not found" });
                    return true;
                }

                const body = await readBody(req);
                const errors = validate(runtime, name, body);
                if (Object.keys(errors).length) {
                    sendJson(res, 400, { errors });
                    return true;
                }

                writeAgentFile(found.project.rootPath, name, body);
                const [entry] = readProjectAgents(runtime, found.project.rootPath)
                    .filter(agent => agent.name === name);
                sendJson(res, 200, { agent: entry });
                return true;
            }

            if (req.method === "DELETE" && name) {

                const target = path.join(found.project.rootPath, ".agent", "agents", `${name}.md`);
                if (!fs.existsSync(target)) {
                    sendJson(res, 404, { error: "project agent not found" });
                    return true;
                }
                fs.unlinkSync(target);
                sendJson(res, 200, { deleted: name });
                return true;
            }

            return false;

        } catch (error) {
            sendJson(res, error.status || 500, { error: error.message || "project agent write failed" });
            return true;
        }
    }

    /* ---------------------------------------------------------------- */
    /* internal agents and the list                                      */

    const internalMatch = INTERNAL_PATH.exec(pathname);
    if (!internalMatch) return false;

    const [, name] = internalMatch;

    if (req.method === "GET") {

        const read = consoleAuth.authorize(claims, { permission: "project:read" });
        if (refuse(read)) return true;

        try {

            /* item 34 / D9: a project token sees its own project's agents
               only — no other project, no internal group, no personas */
            const scoped = !consoleAuth.allowsAllProjects(claims);
            const visible = consoleAuth.visibleProjects(
                claims,
                runtime.projects.registry().list()
            );

            if (name) {

                if (!scoped) {
                    const internal = findInternal(runtime, name);
                    if (internal) {
                        sendJson(res, 200, { agent: agentEntry(runtime, internal, "internal") });
                        return true;
                    }
                }

                for (const project of visible) {
                    const found = projectAgentsOf(runtime, project.id);
                    const hit = !found.missing && found.entries.find(agent => agent.name === name);
                    if (hit) {
                        sendJson(res, 200, {
                            agent: { ...hit, project_id: project.id, project_name: project.name }
                        });
                        return true;
                    }
                }

                sendJson(res, 404, { error: "agent not found" });
                return true;
            }

            const internal = scoped
                ? []
                : internalAgents(runtime).map(agent => agentEntry(runtime, agent, "internal"));

            const projectAgents = visible.flatMap(project =>
                readProjectAgents(runtime, project.rootPath)
                    .map(entry => ({ ...entry, project_id: project.id, project_name: project.name }))
            );

            /* item 33/36: a persona's real model, resolved the way the
               discussion caller resolves it (its model_role layer) */
            const personas = scoped
                ? []
                : core.discussion.listPersonas().map(persona => {
                    const resolved = runtime.endpointFor(
                        persona.model_role || "L1",
                        { name: persona.id, ...(persona.model ? { model: persona.model } : {}) }
                    );
                    return {
                        ...persona,
                        layer: resolved.role,
                        effective_model: resolved.model,
                        model_source: resolved.model_source
                    };
                });

            sendJson(res, 200, {
                internal,
                project: projectAgents,
                personas,
                known: { tools: toolNames(runtime), skills: skillNames(runtime) }
            });
            return true;
        } catch (error) {
            sendJson(res, error.status || 500, { error: error.message || "agents unavailable" });
            return true;
        }
    }

    /* editing an internal agent only ever touches AGENT_OVERRIDES (item 38):
       no restart, agents.json untouched */
    if (req.method === "PUT" && name) {

        if (requireAdmin()) return true;

        try {
            const internal = findInternal(runtime, name);
            if (!internal) {
                sendJson(res, 404, { error: "internal agent not found" });
                return true;
            }

            const body = await readBody(req);
            const errors = {};
            if (body.model !== undefined && body.model !== null && body.model !== "") {
                if (typeof body.model !== "string") errors.model = "Model must be a string.";
                else {
                    try {
                        core.ProviderCatalog.resolveRef(
                            body.model,
                            core.ProviderCatalog.parse(runtime.settings.get("PROVIDERS")),
                            { primaryEndpoint: core.ProviderResolution.hasPrimaryEndpoint(runtime.settings) }
                        );
                    } catch (error) {
                        errors.model = error.message;
                    }
                }
            }
            if (body.temperature !== undefined && body.temperature !== null && body.temperature !== "") {
                const value = Number(body.temperature);
                if (!Number.isFinite(value) || value < 0 || value > 2) {
                    errors.temperature = "Temperature must be between 0 and 2.";
                }
            }
            if (Object.keys(errors).length) {
                sendJson(res, 400, { errors });
                return true;
            }

            let map;
            try {
                map = JSON.parse(String(runtime.settings.get("AGENT_OVERRIDES") || "").trim() || "{}");
            } catch {
                map = {};
            }
            const entry = { ...(map[name] || {}) };
            if (body.model !== undefined) {
                if (body.model === null || body.model === "") delete entry.model;
                else entry.model = String(body.model);
            }
            if (body.temperature !== undefined) {
                if (body.temperature === null || body.temperature === "") delete entry.temperature;
                else entry.temperature = Number(body.temperature);
            }
            if (Object.keys(entry).length) map[name] = entry;
            else delete map[name];

            const remaining = Object.keys(map).length;
            if (remaining) runtime.settings.set("AGENT_OVERRIDES", JSON.stringify(map));
            else runtime.settings.reset("AGENT_OVERRIDES");

            sendJson(res, 200, { agent: agentEntry(runtime, internal, "internal") });
            return true;
        } catch (error) {
            sendJson(res, error.status || 500, { error: error.message || "override failed" });
            return true;
        }
    }

    if (req.method === "DELETE" && name) {

        if (requireAdmin()) return true;

        try {
            const internal = findInternal(runtime, name);
            if (!internal) {
                sendJson(res, 404, { error: "internal agent not found" });
                return true;
            }
            let map;
            try {
                map = JSON.parse(String(runtime.settings.get("AGENT_OVERRIDES") || "").trim() || "{}");
            } catch {
                map = {};
            }
            if (map[name]) {
                delete map[name];
                if (Object.keys(map).length) runtime.settings.set("AGENT_OVERRIDES", JSON.stringify(map));
                else runtime.settings.reset("AGENT_OVERRIDES");
            }
            sendJson(res, 200, { agent: agentEntry(runtime, internal, "internal") });
            return true;
        } catch (error) {
            sendJson(res, error.status || 500, { error: error.message || "override reset failed" });
            return true;
        }
    }

    return false;
};
