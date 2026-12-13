"use strict";

/*
|--------------------------------------------------------------------------
| Markdown agent definitions (roadmap P5-01)
|--------------------------------------------------------------------------
|
| A project defines its own sub-agents as files in .agent/agents/*.md: a
| frontmatter block, then the agent's instructions.
|
|   ---
|   name: reviewer
|   description: Reviews a diff for bugs and missing tests
|   tools: fs_read, fs_list, git_diff, terminal_exec
|   disallowedTools: fs_delete
|   model: gpt-4.1
|   temperature: 0.2
|   maxTurns: 12
|   skills: [codebase_analysis]
|   ---
|   You are a strict code reviewer. ...
|
| Each becomes an agents.json-shaped profile with a persona of its own
| (the body is its system prompt), beside the registry's agents. A project
| agent with the name of a registry agent replaces it for runs in that
| project; main_agent cannot be replaced. Keys this runtime does not apply
| yet (permissionMode, mcpServers, hooks, memory, isolation) are reported
| as warnings, not silently honoured. The files are read again only when
| one of them changes.
*/

const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const boundary = require("../context/WorkspaceBoundary");

const LIMITS = Object.freeze({ files: 50, bytes: 64 * 1024, prompt: 20000, maxTurns: 200 });
const NAME = /^[a-z][a-z0-9_-]{1,47}$/;
const UNSUPPORTED = Object.freeze(["permissionMode", "mcpServers", "hooks", "memory", "isolation", "color"]);
const DEFAULT_CONTRACT = Object.freeze(["Report only results confirmed by runtime execution."]);


/* the YAML subset frontmatter uses: scalars, [a, b] and "- item" lists */
function parseFrontmatter(text) {

    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);

    if (!match) return { data: {}, body: text };

    const data = {};
    let listKey = null;

    for (const raw of match[1].split(/\r?\n/)) {

        const line = raw.replace(/\s+#.*$/, "");

        if (!line.trim()) continue;

        const item = /^\s*-\s+(.*)$/.exec(line);

        if (item && listKey) {
            data[listKey].push(scalar(item[1]));
            continue;
        }

        const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);

        if (!pair) continue;

        const [, key, value] = pair;

        if (value === "") {
            data[key] = [];
            listKey = key;
            continue;
        }

        listKey = null;
        data[key] = /^\[.*\]$/.test(value.trim())
            ? value.trim().slice(1, -1).split(",").map(part => scalar(part)).filter(part => part !== "")
            : scalar(value);
    }

    return { data, body: match[2] };
}


function scalar(value) {

    const text = String(value).trim().replace(/^(["'])(.*)\1$/, "$2");

    if (text === "true") return true;
    if (text === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);

    return text;
}


function listOf(value) {

    if (Array.isArray(value)) return value.map(String).map(item => item.trim()).filter(Boolean);
    if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean);

    return [];
}


/*
| One file → { agent, persona, warnings } or { error }. `known` has the
| tool and skill names that exist, so a typo is reported, not ignored.
*/
function toProfile(file, text, known) {

    const { data, body } = parseFrontmatter(text);
    const warnings = [];
    const name = String(data.name || path.basename(file, ".md")).trim().toLowerCase();
    const prompt = body.trim();

    if (!NAME.test(name)) return { error: `${file}: the name "${name}" is not a valid agent name (a-z, 0-9, _ or -)` };
    if (name === "main_agent") return { error: `${file}: main_agent cannot be redefined by a project` };
    if (!prompt) return { error: `${file}: the instructions (the text after the frontmatter) are empty` };

    const description = String(data.description || prompt.split(/\r?\n/)[0]).trim().slice(0, 300);

    for (const key of UNSUPPORTED) {
        if (data[key] !== undefined) warnings.push(`${file}: "${key}" is not applied yet and was ignored`);
    }

    const disallowed = new Set(listOf(data.disallowedTools ?? data.disallowed_tools));
    const wanted = data.tools === undefined || data.tools === "*" ? [...known.tools] : listOf(data.tools);
    const tools = [];

    for (const tool of wanted) {
        if (disallowed.has(tool)) continue;
        if (known.tools.has(tool)) tools.push(tool);
        else warnings.push(`${file}: unknown tool "${tool}" was left out`);
    }

    const skills = listOf(data.skills).filter(skill => {
        if (known.skills.has(skill)) return true;
        warnings.push(`${file}: unknown skill "${skill}" was left out`);
        return false;
    });

    const maxTurns = Number(data.maxTurns ?? data.max_turns);
    const temperature = Number(data.temperature);
    const delegate = data.delegation === true;
    const persona = { name: `project:${name}`, description, system_prompt: prompt.slice(0, LIMITS.prompt) };

    return {
        persona,
        warnings,
        agent: {
            name,
            description,
            persona: persona.name,
            capabilities: [],
            output_contract: listOf(data.outputContract ?? data.output_contract).length ? listOf(data.outputContract ?? data.output_contract) : [...DEFAULT_CONTRACT],
            skills,
            tools,
            model: typeof data.model === "string" && data.model !== "inherit" ? data.model : "auto-switch",
            ...(Number.isFinite(temperature) ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
            ...(Number.isInteger(maxTurns) && maxTurns > 0 ? { max_turns: Math.min(maxTurns, LIMITS.maxTurns) } : {}),
            delegation: delegate ? { enabled: true, max_depth: 1, max_children: 3 } : { enabled: false, max_depth: 0, max_children: 0 },
            source: file
        }
    };
}


const DIR = path.join(".agent", "agents");

function readAgentDefinitions(root) {
    let names;
    try {
        names = fs.readdirSync(boundary.projectPath(root, DIR))
            .filter(name => name.endsWith(".md")).sort().slice(0, LIMITS.files);
    } catch {
        return []; /* no readable project agent directory */
    }
    return names.flatMap(name => {
        try {
            return [{ name, ...boundary.readProjectFile(root, path.join(DIR, name), LIMITS.bytes) }];
        } catch {
            return []; /* unreadable, changed, or not a boundary-safe regular file */
        }
    });
}


function createProjectAgents({ known, onWarning = () => {} }) {

    const cache = new Map();

    /* { agents: [...], personas: [...], warnings: [...] } for a root */
    function load(root) {

        if (!root) return { agents: [], personas: [], warnings: [] };

        const files = readAgentDefinitions(root);
        const signature = JSON.stringify(files.map(({ name, size, bytes }) =>
            [name, size, bytes ? crypto.createHash("sha256").update(bytes).digest("hex") : null]));
        const cached = cache.get(root);

        if (cached && cached.signature === signature) return cached.value;

        const names = known();
        const value = { agents: [], personas: [], warnings: [] };
        const seen = new Set();

        for (const file of files) {

            const relative = path.join(".agent", "agents", file.name);

            if (!file.bytes) {
                value.warnings.push(`${relative}: larger than ${LIMITS.bytes} bytes, skipped`);
                continue;
            }

            const result = toProfile(relative, file.bytes.toString("utf8"), names);

            if (result.error) {
                value.warnings.push(result.error);
                continue;
            }

            if (seen.has(result.agent.name)) {
                value.warnings.push(`${relative}: a second agent named "${result.agent.name}", skipped`);
                continue;
            }

            seen.add(result.agent.name);
            value.agents.push(result.agent);
            value.personas.push(result.persona);
            value.warnings.push(...result.warnings);
        }

        cache.set(root, { signature, value });
        value.warnings.forEach(warning => onWarning(warning));

        return value;
    }

    /* the registry's agents with the project's in their place, then the new ones */
    function mergeList(base, root) {

        const own = load(root).agents;

        if (!own.length) return base;

        const byName = new Map(own.map(agent => [agent.name, agent]));

        return [...base.map(agent => byName.get(agent.name) || agent), ...own.filter(agent => !base.some(item => item.name === agent.name))];
    }

    function mergeMap(base, root, kind) {

        const own = load(root)[kind];

        if (!own.length) return base;

        const merged = new Map(base);

        for (const item of own) merged.set(item.name, item);

        return merged;
    }

    return { load, mergeList, mergeMap };
}


module.exports = { parseFrontmatter, toProfile, createProjectAgents, readAgentDefinitions };
