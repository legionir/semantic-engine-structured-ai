"use strict";

/*
|--------------------------------------------------------------------------|
| Registry and execution-rule wiring (split from registries.js)
|--------------------------------------------------------------------------|
|
| These come from files, so they are cached rather than re-read on every
| access, but the cache is invalidated when a file changes on disk. An
| operator editing policy.json or agents.json next to a running console
| gets the new behaviour on the next run instead of after a restart.
|
| Prompt files are re-read when they change, so editing the orchestrator
| prompt or the execution rules does not need a restart either.
*/

const fs = require("fs");
const path = require("path");
const settings = require("../config");
const events = require("../events");
const { createExecutionRules } = require("../prompt/ExecutionRules");
const { createAgentRegistries } = require("../registry/AgentRegistries");
const registryLoader = require("../registry/RegistryLoader");
const AgentRegistry = require("../registry/AgentRegistry");
const ToolRegistry = require("../registry/ToolRegistry");
const SkillRegistry = require("../registry/SkillRegistry");

module.exports = function createRegistryWiring({ host, policyEngineHolder }) {

    const {
        CONFIG_DIR,
        REGISTRY_DIR,
        RUNTIME_DIR,
        SCHEMA_DIR,
        readText
    } = host;

    /* set up by a later factory, so looked up when called */
    const resolveTools = (...args) => host.resolveTools(...args);

    const executionRuleRuntime = createExecutionRules({
        fs,
        path,
        configDir: CONFIG_DIR,
        readText,
        allTools: () => TOOLS_OF(),
        resolveTools,
        getPolicyEngine: () => policyEngineHolder.engine
    });

    const {
        executionRules,
        systemPrompt,
        filterExecutionRules
    } = executionRuleRuntime;

    const agentRegistries = createAgentRegistries({
        path,
        settings,
        registryLoader,
        AgentRegistry,
        ToolRegistry,
        SkillRegistry,
        events,
        policyEngineHolder,
        registryDir: REGISTRY_DIR,
        schemaDir: SCHEMA_DIR,
        runtimeDir: RUNTIME_DIR
    });

    const {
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
    } = agentRegistries;

    return {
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
    };
};
