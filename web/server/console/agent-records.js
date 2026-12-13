"use strict";

/*
|---------------------------------------------------------------------------
| Agent records: the shapes behind the console's agents API
|---------------------------------------------------------------------------
|
| One shared shape for GET /api/agents (list, detail, form), the project's
| .agent/agents/*.md files, and the AGENT_OVERRIDES map validation
| (plan phase 4, items 34/37/38/41). routes/agents.js serves the HTTP
| verbs; routes/control.js reuses the override validation so a broken map
| never reaches the settings.
|
| The layer a profile resolves at decides the model it shows: main_agent
| runs at MAIN (depth 0), every other agent is spawned as a sub-agent and
| runs at L1 (depth 1) — item 36, "the displayed model is the executed
| one". Personas resolve at their own model_role.
*/

const fs = require("fs");
const path = require("path");

const core = require("../../../agent");

const NAME = /^[a-z][a-z0-9_-]{1,47}$/;


function listOf(value) {

    if (Array.isArray(value)) return value.map(String).map(v => v.trim()).filter(Boolean);
    if (typeof value === "string") return value.split(",").map(v => v.trim()).filter(Boolean);
    return [];
}


function toolNames(runtime) {

    /* the catalogue is OpenAI-style {type:"function",function:{name}} */
    return (runtime.registries.TOOLS || [])
        .map(tool => tool.function && tool.function.name)
        .filter(Boolean);
}


function skillNames(runtime) {

    return (runtime.registries.SKILLS || []).map(skill => skill.name).filter(Boolean);
}


function personaPrompt(runtime, personaName) {

    const found = (runtime.registries.PERSONAS || []).find(p => p.name === personaName);
    return found ? found.system_prompt || "" : "";
}


function overrideOf(runtime, name) {

    try {
        const map = JSON.parse(String(runtime.settings.get("AGENT_OVERRIDES") || "").trim() || "{}");
        return map && typeof map === "object" && map[name] ? map[name] : null;
    } catch {
        return null;
    }
}


/* the layer a profile executes at: the root at MAIN, a spawned agent at L1 */
function layerOf(agent) {

    return agent.name === "main_agent" ? "MAIN" : "L1";
}


/* the model ref the agent runs on does not resolve: a stale override
   (saved bare, or its provider removed) says how to fix it */
function modelErrorOf(resolved) {

    const error = resolved && resolved.endpoint_error;

    if (!error || error.code === "no_model") return null;

    const hint = error.code === "unknown_provider" && resolved.model_source === "agent"
        ? " Choose the model again from the provider list in this agent's override."
        : "";

    return `${error.message}${hint}`;
}


/* one shared shape for the list, the detail page and the form */
function agentEntry(runtime, agent, kind) {

    const layer = layerOf(agent);
    const resolved = runtime.endpointFor(layer, agent);

    return {
        name: agent.name,
        kind,
        layer,
        description: agent.description || "",
        persona: agent.persona || null,
        delegation: agent.delegation || null,
        tools: agent.tools || [],
        forbidden_tools: agent.disallowed_tools || agent.disallowedTools || [],
        skills: agent.skills || [],
        maxTurns: agent.max_turns ?? null,
        temperature: agent.temperature ?? null,
        model: agent.model ?? null,
        effective_model: resolved.model_ref || resolved.model,
        model_source: resolved.model_source,
        override: overrideOf(runtime, agent.name),
        model_error: modelErrorOf(resolved),
        instructions: kind === "internal"
            ? personaPrompt(runtime, agent.persona)
            : agent.instructions || ""
    };
}


function projectAgentsOf(runtime, projectId) {

    let project;
    try {
        project = runtime.projects.registry().get(projectId);
    } catch {
        return { missing: true };
    }
    if (!project) return { missing: true };
    return { project, entries: readProjectAgents(runtime, project.rootPath) };
}


/* the project's .agent/agents/*.md, read straight from disk so the form
   sees the forbidden tools too (toProfile folds them out of `tools`) */
function readProjectAgents(runtime, root) {

    const entries = [];
    for (const { name: file, bytes } of core.MarkdownAgents.readAgentDefinitions(root)) {
        if (!bytes) continue;
        const { data, body } = core.MarkdownAgents.parseFrontmatter(bytes.toString("utf8"));
        const name = String(data.name || file.replace(/\.md$/, "")).trim().toLowerCase();
        const temperature = Number(data.temperature);
        const maxTurns = Number(data.maxTurns ?? data.max_turns);
        entries.push({
            name,
            kind: "project",
            layer: "L1",
            description: String(data.description || "").trim().slice(0, 300),
            persona: `project:${name}`,
            delegation: data.delegation === true
                ? { enabled: true, max_depth: 1, max_children: 3 }
                : { enabled: false, max_depth: 0, max_children: 0 },
            tools: data.tools === undefined || data.tools === "*" ? ["*"] : listOf(data.tools),
            forbidden_tools: listOf(data.disallowedTools ?? data.disallowed_tools),
            skills: listOf(data.skills),
            maxTurns: Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : null,
            temperature: Number.isFinite(temperature) ? temperature : null,
            model: typeof data.model === "string" ? data.model : "",
            effective_model: "",
            model_source: "",
            override: null,
            instructions: body.trim(),
            source: `.agent/agents/${file}`
        });
    }

    for (const entry of entries) {
        const resolved = runtime.endpointFor("L1", {
            name: entry.name,
            model: entry.model,
            temperature: entry.temperature ?? undefined
        });
        entry.effective_model = resolved.model;
        entry.model_source = resolved.model_source;
        entry.override = overrideOf(runtime, entry.name);
    }

    return entries;
}


function internalAgents(runtime) {

    return runtime.registries.AGENTS || [];
}


function findInternal(runtime, name) {

    return internalAgents(runtime).find(agent => agent.name === name) || null;
}


/* item 41: nothing is written before every field checks out; the errors
   come back keyed by field so the form shows them in place */
function validate(runtime, name, body) {

    const errors = {};

    if (!NAME.test(name)) {
        errors.name = "Use a-z, 0-9, _ or -, starting with a letter (max 48 characters).";
    } else if (name === "main_agent") {
        errors.name = "main_agent cannot be redefined by a project.";
    }

    const instructions = typeof body.instructions === "string" ? body.instructions.trim() : "";
    if (!instructions) {
        errors.instructions = "Instructions are required.";
    }

    if (body.tools !== undefined) {
        const known = new Set(toolNames(runtime));
        for (const tool of listOf(body.tools)) {
            if (tool !== "*" && !known.has(tool)) {
                errors.tools = `Unknown tool: ${tool}`;
                break;
            }
        }
    }

    if (body.forbidden_tools !== undefined) {
        const known = new Set(toolNames(runtime));
        for (const tool of listOf(body.forbidden_tools)) {
            if (!known.has(tool)) {
                errors.forbidden_tools = `Unknown tool: ${tool}`;
                break;
            }
        }
    }

    if (body.temperature !== undefined && body.temperature !== null && body.temperature !== "") {
        const value = Number(body.temperature);
        if (!Number.isFinite(value) || value < 0 || value > 2) {
            errors.temperature = "Temperature must be between 0 and 2.";
        }
    }

    if (body.maxTurns !== undefined && body.maxTurns !== null && body.maxTurns !== "") {
        const value = Number(body.maxTurns);
        if (!Number.isInteger(value) || value < 1 || value > 200) {
            errors.maxTurns = "maxTurns must be a whole number between 1 and 200.";
        }
    }

    if (body.model !== undefined && body.model !== null && body.model !== "") {
        if (typeof body.model !== "string") {
            errors.model = "Model must be a string.";
        } else {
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

    return errors;
}


/* item 38: AGENT_OVERRIDES is a JSON map of agent name → {model,
   temperature}; a broken map throws before control.js writes it */
function validateAgentOverrides(raw) {

    const map = JSON.parse(String(raw || "").trim() || "{}");

    if (!map || typeof map !== "object" || Array.isArray(map)) {
        throw new Error("AGENT_OVERRIDES must be a JSON object of agent name → {model, temperature}");
    }

    for (const [name, entry] of Object.entries(map)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error(`AGENT_OVERRIDES[${name}] must be an object`);
        }
        if (entry.model !== undefined && typeof entry.model !== "string") {
            throw new Error(`AGENT_OVERRIDES[${name}].model must be a string`);
        }
        if (entry.temperature !== undefined && !Number.isFinite(Number(entry.temperature))) {
            throw new Error(`AGENT_OVERRIDES[${name}].temperature must be a number`);
        }
    }
}


/* the frontmatter subset MarkdownAgents parses, in its own key order */
function serialize(name, body) {

    const lines = [`name: ${name}`];
    const description = String(body.description || "").replace(/\r?\n/g, " ").trim();
    if (description) lines.push(`description: ${description}`);

    const tools = listOf(body.tools);
    if (tools.length) lines.push(`tools: ${tools.join(", ")}`);

    const forbidden = listOf(body.forbidden_tools);
    if (forbidden.length) lines.push(`disallowedTools: ${forbidden.join(", ")}`);

    const model = typeof body.model === "string" ? body.model.trim() : "";
    if (model && model !== "auto-switch") lines.push(`model: ${model}`);

    if (body.temperature !== undefined && body.temperature !== null && body.temperature !== "") {
        lines.push(`temperature: ${Number(body.temperature)}`);
    }

    const maxTurns = Number(body.maxTurns);
    if (Number.isInteger(maxTurns) && maxTurns > 0) lines.push(`maxTurns: ${maxTurns}`);

    const skills = listOf(body.skills);
    if (skills.length) lines.push(`skills: [${skills.join(", ")}]`);

    return `---\n${lines.join("\n")}\n---\n${String(body.instructions || "").trim()}\n`;
}


function agentTarget(root, name) {
    if (!NAME.test(name)) throw Object.assign(new Error("invalid project agent name"), { status: 400 });
    try {
        return core.WorkspaceBoundary.projectPath(root, path.join(".agent", "agents", `${name}.md`));
    } catch (error) {
        throw Object.assign(error, { status: 400 });
    }
}

function writeAgentFile(root, name, body, { create = false } = {}) {
    const target = agentTarget(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const dir = fs.mkdtempSync(path.join(path.dirname(target), ".agent-stage-"));
    const temp = path.join(dir, "profile");
    const identity = fs.lstatSync(dir);
    const ownsStage = () => {
        try {
            const current = fs.lstatSync(core.WorkspaceBoundary.projectPath(root, path.relative(root, dir)));
            return current.isDirectory() && current.ino === identity.ino && current.dev === identity.dev;
        } catch {
            return false;
        }
    };
    try {
        fs.writeFileSync(temp, serialize(name, body), { flag: "wx", mode: 0o644 });
        agentTarget(root, name);
        if (!ownsStage()) throw Object.assign(new Error("agent staging directory changed"), { status: 409 });
        if (create) fs.linkSync(temp, target);
        else fs.renameSync(temp, target);
    } finally {
        if (ownsStage()) {
            core.BestEffort.removeFile(temp);
            core.BestEffort.removeEmptyDirectory(dir);
        }
    }
    return target;
}

function deleteAgentFile(root, name) {
    fs.unlinkSync(agentTarget(root, name));
}


module.exports = {
    toolNames,
    skillNames,
    agentEntry,
    projectAgentsOf,
    readProjectAgents,
    internalAgents,
    findInternal,
    validate,
    validateAgentOverrides,
    writeAgentFile,
    deleteAgentFile
};
