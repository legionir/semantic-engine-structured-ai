/*
| Role-based endpoint configuration shared by the agent and prompt layer.
| Keep provider-independent model selection here; transport-specific
| request construction belongs to the provider adapters.
|
| Model priority: the session pick (REPL /model, CLI --model) — MAIN
| only — beats the agent's own model, which beats the role's layer
| model. An empty L1–L3 / SUMMARY layer inherits MAIN's layer model
| (model_source "inherited:MAIN"). There is no default model and no
| AGENT_MODEL: a MAIN with nothing configured has no model and the
| executor refuses to send. "auto-switch" means "no specific model".
|
| Where the model runs is resolved ONCE, here, through
| ProviderResolution (PROVIDERS entry or an explicit endpoint): the
| profile carries the provider, its base URL, endpoint, key and headers,
| or an endpoint_error the executor turns into a clear refusal. Every
| request path (main, sub-agents, summariser, compaction, discussions)
| reads the same profile.
*/

const LayerModelChain = require("../config/LayerModelChain");
const { resolveProvider, primaryBaseUrl, chatEndpoint } = require("./ProviderResolution");

const ROLES = ["MAIN", "L1", "L2", "L3", "SUMMARY"];


function specificModel(value) {
    const text = String(value || "").trim();
    return text && text !== "auto-switch" ? text : "";
}

function configuredLayerModel(settings, role) {
    const chain = LayerModelChain.read(settings, role);
    if (chain.length) return { chosen: chain[0], source: "chain", chain };
    const layerModel = specificModel(settings.get(`ENDPOINT_${role}_MODEL`));
    if (layerModel) return { chosen: layerModel, source: "layer" };
    if (role !== "MAIN") {
        const mainModel = specificModel(settings.get("ENDPOINT_MAIN_MODEL"));
        if (mainModel) return { chosen: mainModel, source: "inherited:MAIN" };
        const [first] = LayerModelChain.read(settings, "MAIN");
        if (first) return { chosen: first, source: "inherited:MAIN-chain", chain: [first] };
    }
    return { chosen: "", source: "" };
}


function createEndpointProfiles({ settings, schemaAllowed, getRunEffort = () => null }) {

    /* the REPL /model or CLI --model session pick: in-memory on purpose,
       so it never persists to settings, and it applies to MAIN only */
    let sessionModel = "";

    /* the explicit primary endpoint, or "" — never a built-in address */
    function currentBaseUrl() {
        return primaryBaseUrl(settings, null).baseUrl;
    }

    /* the explicit primary endpoint's chat URL, or "" */
    function currentEndpoint() {
        const base = currentBaseUrl();
        return base ? chatEndpoint(String(settings.get("AGENT_PROVIDER") || "openai-compatible"), base) : "";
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
        if (["override", "project", "session"].includes(settings.sourceOf("AGENT_TEMPERATURE"))) {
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

    /* the session pick or the agent's own model (REPL banner); the layer
       model is shown by the LLM settings and endpointOverview */
    function activeModel(agentDefinition) {
        const consoleModel = specificModel(sessionModel);
        const agentModel = agentDefinition
            ? overrideModel(agentDefinition.name) || specificModel(agentDefinition.model)
            : "";
        return consoleModel || agentModel;
    }

    /* which model a role runs on and why: console (MAIN only) > agent >
       layer > MAIN's layer for an empty L1–L3 / SUMMARY */
    function chosenModelFor(name, agentDefinition) {
        const consoleModel = name === "MAIN" ? specificModel(sessionModel) : "";
        if (consoleModel) return { chosen: consoleModel, source: "console" };

        const agentModel = agentDefinition
            ? overrideModel(agentDefinition.name) || specificModel(agentDefinition.model)
            : "";
        if (agentModel) return { chosen: agentModel, source: "agent" };

        return configuredLayerModel(settings, name);
    }

    function endpointFor(role, agentDefinition, chainRef = null) {
        const name = ROLES.includes(role) ? role : "MAIN";
        const { chosen, source, chain } = chainRef
            ? { chosen: chainRef, source: "chain" }
            : chosenModelFor(name, agentDefinition);

        /* the provider, endpoint, key and headers: one resolution for
           every role (ProviderResolution) */
        const resolved = chosen ? resolveProvider(settings, name, chosen, { namedOnly: Boolean(chain || chainRef) }) : null;
        const model = resolved ? resolved.model || "" : "";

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

        const endpointError = resolved && resolved.error ? resolved.error : null;

        return {
            role: name,
            base_url: resolved && !endpointError ? resolved.base_url : "",
            endpoint: resolved && !endpointError ? resolved.endpoint : "",
            api_key: resolved && !endpointError ? resolved.api_key : undefined,
            headers: resolved && !endpointError ? resolved.headers : {},
            model,
            model_ref: chosen,
            model_source: source,
            ...(chain ? { model_chain: chain } : {}),
            provider: resolved ? resolved.provider || null : null,
            ...(resolved && resolved.provider_id ? { provider_id: resolved.provider_id } : {}),
            provider_type: resolved ? resolved.provider_type || null : null,
            ...(endpointError ? { endpoint_error: endpointError } : {}),
            temperature: roleTemperature >= 0
                ? roleTemperature
                : activeTemperature(agentDefinition),
            reasoning_effort: reasoningEffort
        };
    }

    /* what each role runs on. The model's runtime context gets the lean
       form; { detail: true } (the console routes) adds the provider ref
       and the resolution error */
    function endpointOverview({ detail = false } = {}) {
        return ROLES.map(role => {
            const resolved = endpointFor(role, null);
            return {
                role,
                model: resolved.model,
                model_source: resolved.model_source,
                temperature: resolved.temperature,
                reasoning_effort: resolved.reasoning_effort,
                base_url: resolved.base_url,
                inherits: settings.get(`ENDPOINT_${role}_BASE_URL`) === "",
                sends_schema: schemaAllowed(resolved, role),
                ...(detail ? {
                    model_ref: resolved.model_ref,
                    ...(resolved.model_chain ? { model_chain: resolved.model_chain } : {}),
                    provider: resolved.provider,
                    ...(resolved.endpoint_error ? { error: resolved.endpoint_error } : {})
                } : {})
            };
        });
    }

    /* the session pick (REPL /model, CLI --model): a session-scoped,
       in-memory override for MAIN — it deliberately does NOT persist and
       never reaches the summariser or the sub-agent layers */
    function setModelOverride(model) {
        if (!model) {
            sessionModel = "";
            return "";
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


module.exports = { createEndpointProfiles, configuredLayerModel, ROLES };
