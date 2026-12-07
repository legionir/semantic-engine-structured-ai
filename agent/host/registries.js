"use strict";

/*
|--------------------------------------------------------------------------|
| Registries and policy engine
|--------------------------------------------------------------------------|
|
| Execution rules, the agent/tool/skill/persona registries (reloaded when
| their files change) and the policy engine built from them.
|
| Part of the runtime's composition root (agent/agent.js): the factory reads
| what it needs from `host`, which agent.js and the earlier factories have
| filled in, and returns what the rest of the runtime uses.
|
| The two pieces with their own dependency sets live beside this file:
| registry-wiring.js (file-backed registries + execution rules) and
| policy-engine.js (the engine and its audit/log side).
*/

const { createProjectAgents } = require("../registry/MarkdownAgents");
const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const { logs } = require("../runtime/LogStore");
const createRegistryWiring = require("./registry-wiring");
const createPolicyEngine = require("./policy-engine");


module.exports = function createRegistries(host) {

    const { logLine } = host;

    /* assigned after the wiring, which only ever reads it lazily */
    const POLICY_ENGINE_HOLDER = { engine: null };

    const {
        executionRules,
        systemPrompt,
        filterExecutionRules,
        agentRegistries,
        registrySignature,
        loadRegistries,
        SKILLS_OF,
        TOOLS_OF,
        TOOL_GROUPS_OF,
        POLICY_OF,
        RESPONSE_FORMAT_OF,
        CONFIGURED_RUNTIME_OF,
        SKILL_REGISTRY_OF,
        TOOL_REGISTRY_OF
    } = createRegistryWiring({ host, policyEngineHolder: POLICY_ENGINE_HOLDER });


    /*
    | P5-01: the run's project may define its own sub-agents in
    | .agent/agents/*.md. They join the registry's agents (and replace one of
    | the same name) for runs in that project; a run outside a project reads
    | them from the workspace root.
    */
    const projectAgents = createProjectAgents({
        known: () => ({ tools: new Set(TOOL_REGISTRY_OF().keys()), skills: new Set(SKILL_REGISTRY_OF().keys()) }),
        onWarning: warning => logs.warn("agents", warning)
    });

    const runRoot = () => host.currentRun?.()?.project?.workspaceRoot || WORKSPACE_ROOT;
    const AGENTS_OF = () => projectAgents.mergeList(agentRegistries.AGENTS_OF(), runRoot());
    const AGENT_REGISTRY_OF = () => projectAgents.mergeMap(agentRegistries.AGENT_REGISTRY_OF(), runRoot(), "agents");
    const PERSONAS_OF = () => [...agentRegistries.PERSONAS_OF(), ...projectAgents.load(runRoot()).personas];
    const PERSONA_REGISTRY_OF = () => projectAgents.mergeMap(agentRegistries.PERSONA_REGISTRY_OF(), runRoot(), "personas");


    /*
    | The personas the discussion_* profiles point at. They exist in the
    | registries for validation and tool mapping, but the prompt catalogues
    | stay focused on delegation, so call sites that build those catalogues
    | filter them out with this set.
    */

    function discussionPersonaNames() {

        const names = new Set();

        for (const agent of AGENTS_OF()) {

            if (agent.name.startsWith("discussion_") && agent.persona) {
                names.add(agent.persona);
            }
        }

        return names;
    }


    /*
    |--------------------------------------------------------------------------|
    | Policy Engine
    |--------------------------------------------------------------------------|
    |
    | Built last: the wiring above only reads the holder lazily, so the
    | engine exists before anything asks it for a decision.
    */
    POLICY_ENGINE_HOLDER.engine =
        createPolicyEngine({
            policy: POLICY_OF(),
            toolGroups: TOOL_GROUPS_OF(),
            logLine
        });


    const POLICY_ENGINE =
        POLICY_ENGINE_HOLDER.engine;


    return {
        AGENTS_OF,
        AGENT_REGISTRY_OF,
        CONFIGURED_RUNTIME_OF,
        PERSONAS_OF,
        PERSONA_REGISTRY_OF,
        POLICY_ENGINE,
        POLICY_OF,
        RESPONSE_FORMAT_OF,
        SKILLS_OF,
        SKILL_REGISTRY_OF,
        TOOLS_OF,
        TOOL_GROUPS_OF,
        TOOL_REGISTRY_OF,
        discussionPersonaNames,
        executionRules,
        filterExecutionRules,
        loadRegistries,
        registrySignature,
        systemPrompt
    };
};
