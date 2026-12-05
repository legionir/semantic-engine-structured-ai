/*
| Role-based endpoint configuration shared by the agent and prompt layer.
| Keep provider-independent model selection here; transport-specific
| request construction belongs to the provider adapters. A layer's model
| may be a Provider/Model reference into PROVIDERS; only the model part
| reaches the profile (the provider is routed in RoleProfileOverrides).
|
| Model priority (plan item 32): a console-selected model beats the
| agent's own model, which beats the role's layer model, which beats
| the AGENT_MODEL default — "auto-switch" means "no specific model"
| and falls through to the next level. The console pick is the REPL's
| /model session pick, held in memory for this process only; a settings
| AGENT_MODEL (saved from the Global config UI, env, or defaults) is
| the default level — a layer's own value overrides it, as the Layers
| section's note promises. Saving a model in Global config must never
| masquerade as a console pick and silently beat every layer.
*/

const { parse, resolveRef } = require("./ProviderCatalog");

const ROLES = ["MAIN", "L1", "L2", "L3", "SUMMARY"];


function createEndpointProfiles({ settings, schemaAllowed, defaultBaseUrl, getRunEffort = () => null }) {

    /* the REPL /model session pick: in-memory on purpose, so it can never
       be confused with a settings-saved AGENT_MODEL (see header) */
    let sessionModel = "";

    function currentBaseUrl() {
        return settings.get("AGENT_BASE_URL") || defaultBaseUrl;
    }

    function currentEndpoint() {
        return `${currentBaseUrl()}/chat/completions`;
    }

    function currentApiKey() {
        return settings.get("AGENT_API_KEY");
    }

    function roleForDepth(depth) {
        if (!depth || depth < 1) {
            return "MAIN";
        }
        return depth >= 3 ? "L3" : `L${depth}`;
    }

    /* item 38: AGENT_OVERRIDES is a JSON map of agent name → {model, temperature} */
    function agentOverrideOf(name) {
        if (!name) return {};
        try {
            const map = JSON.parse(String(settings.get("AGENT_OVERRIDES") || "").trim() || "{}");
            const entry = map && typeof map === "object" ? map[name] : null;
            return entry && typeof entry === "object" ? entry : {};
        } catch {
            return {};
        }
    }

    /* "auto-switch" (or an empty value) means "no specific model" */
    function specificModel(value) {
        const text = String(value || "").trim();
        return text && text !== "auto-switch" ? text : "";
    }

    function overrideModel(name) {
        return specificModel(agentOverrideOf(name).model);
    }

    function overrideTemperature(name) {
        const value = agentOverrideOf(name).temperature;
        return value === undefined || value === null || value === "" || !Number.isFinite(Number(value))
            ? null
            : Number(value);
    }

    function activeTemperature(agentDefinition) {
        if (settings.sourceOf("AGENT_TEMPERATURE") === "override") {
            return settings.get("AGENT_TEMPERATURE");
        }
        const overridden = agentDefinition && overrideTemperature(agentDefinition.name);
        if (overridden !== null) {
            return overridden;
        }
        return agentDefinition && agentDefinition.temperature !== undefined &&
            agentDefinition.temperature !== null
            ? agentDefinition.temperature
            : settings.get("AGENT_TEMPERATURE");
    }

    function activeModel(agentDefinition) {
        const consoleModel = specificModel(sessionModel);
        const agentModel = agentDefinition
            ? overrideModel(agentDefinition.name) || specificModel(agentDefinition.model)
            : "";
        return consoleModel || agentModel || settings.get("AGENT_MODEL");
    }

    function endpointFor(role, agentDefinition) {
        const name = ROLES.includes(role) ? role : "MAIN";
        const baseUrl = settings.get(`ENDPOINT_${name}_BASE_URL`) || currentBaseUrl();
        const apiKey = settings.get(`ENDPOINT_${name}_API_KEY`) || currentApiKey();

        /* item 32: console (the /model session pick) > agent > layer >
           AGENT_MODEL. A settings-saved AGENT_MODEL is not a console
           pick — it falls through to the last level so a layer's own
           provider/model wins, as the Layers section's note promises. */
        const consoleModel = specificModel(sessionModel);
        const agentModel = agentDefinition
            ? overrideModel(agentDefinition.name) || specificModel(agentDefinition.model)
            : "";
        const layerModel = specificModel(settings.get(`ENDPOINT_${name}_MODEL`));
        const modelSource = consoleModel ? "console"
            : agentModel ? "agent"
                : layerModel ? "layer"
                    : "default";
        const chosenModel = consoleModel || agentModel || layerModel ||
            String(settings.get("AGENT_MODEL") || "");

        /* A chosen model may be a Provider/Model reference; only the model
           part reaches the profile, the provider is routed in
           RoleProfileOverrides (via provider_id). */
        let model = chosenModel;
        let providerId;
        if (chosenModel) {
            const ref = resolveRef(chosenModel, parse(settings.get("PROVIDERS")));
            model = ref.model || chosenModel;
            if (ref.providerId !== "default") providerId = ref.providerId;
        }

        const roleTemperature = settings.get(`ENDPOINT_${name}_TEMPERATURE`);
        const runEffort = getRunEffort();
        const roleEffort = settings.get(`ENDPOINT_${name}_REASONING_EFFORT`);
        const agentEffort = agentDefinition?.reasoning_effort || settings.get("AGENT_REASONING_EFFORT");
        const reasoningEffort = ["low", "medium", "high", "xhigh"].includes(runEffort)
            ? runEffort
            : ["low", "medium", "high", "xhigh"].includes(roleEffort)
                ? roleEffort
                : ["low", "medium", "high", "xhigh"].includes(agentEffort)
                    ? agentEffort
                    : undefined;

        return {
            role: name,
            base_url: baseUrl,
            endpoint: `${baseUrl}/chat/completions`,
            api_key: apiKey,
            model,
            model_source: modelSource,
            ...(providerId ? { provider_id: providerId } : {}),
            temperature: roleTemperature >= 0
                ? roleTemperature
                : activeTemperature(agentDefinition),
            reasoning_effort: reasoningEffort
        };
    }

    function endpointOverview() {
        return ROLES.map(role => {
            const resolved = endpointFor(role, null);
            return {
                role,
                model: resolved.model,
                temperature: resolved.temperature,
                reasoning_effort: resolved.reasoning_effort,
                base_url: resolved.base_url,
                inherits: settings.get(`ENDPOINT_${role}_BASE_URL`) === "",
                sends_schema: schemaAllowed(resolved, role)
            };
        });
    }

    /* the REPL's /model pick: a session-scoped, in-memory override — it
       deliberately does NOT persist, so the Global config's AGENT_MODEL
       save (which must stay the lowest level) stays distinguishable */
    function setModelOverride(model) {
        if (!model) {
            sessionModel = "";
            return settings.get("AGENT_MODEL");
        }
        sessionModel = String(model);
        return sessionModel;
    }

    return {
        currentBaseUrl,
        currentEndpoint,
        currentApiKey,
        roleForDepth,
        endpointFor,
        endpointOverview,
        setModelOverride,
        activeTemperature,
        activeModel
    };
}


module.exports = { createEndpointProfiles, ROLES };
