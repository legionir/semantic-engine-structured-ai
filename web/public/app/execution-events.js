/*
|--------------------------------------------------------------------------
| Execution tree events
|--------------------------------------------------------------------------
|
| The part of the event reducer (runtime-state.js) that builds the
| execution tree: agents and their iterations, delegations, hooks, tool
| graphs and calls, loops, skills read, and answers that claimed work that
| never ran. reduceExecution(state, event) applies one event and returns
| true when the tree changed. No DOM, no I/O.
*/

import { agentNode, graphNode } from "./execution-model.js";


/* M5-2: the agent node a model request belongs to — never a new one, so a
   direct chat or a discussion outside the run adds nothing to the tree */
function requestNode(state, event) {

    return state.agents.get(event.scope) || state.agents.get(event.agent) || null;
}


/* M5-2: what one node's model requests came to: model, layer, count, tokens */
function countRequest(node, event) {

    const requests = node.requests || (node.requests = { count: 0, failed: 0, cancelled: 0, prompt: 0, completion: 0, estimated: false, model: null, layer: null });
    const tokens = value => (Number.isFinite(value) && value > 0 ? value : 0);

    if (event.type === "request:start") {
        requests.model = event.model || requests.model;
        requests.layer = event.role || requests.layer;
        return;
    }

    requests.count += 1;
    if (event.outcome === "aborted") requests.cancelled += 1;
    else if (event.outcome && event.outcome !== "answered") requests.failed += 1;
    requests.prompt += tokens(event.prompt_tokens);
    requests.completion += tokens(event.completion_tokens);
    requests.estimated = requests.estimated || event.estimated === true;
    requests.model = event.model || requests.model;
    requests.layer = event.role || requests.layer;
}


export function reduceExecution(state, event) {

    switch (event.type) {

        case "agent:start":
            agentNode(state, event.scope || event.agent, event.depth, {
                name: event.agent,
                task: event.task,
                parent: event.parent,
                parentScope: event.parent_scope,
                persona: event.persona,
                delegationId: event.delegation_id
            });
            return true;

        case "agent:iteration":
            agentNode(state, event.scope || event.agent, event.depth).iterations = event.iteration;
            return true;

        case "agent:end":
            agentNode(state, event.scope || event.agent, event.depth).status =
                event.success ? "done" : "failed";
            return true;

        case "delegation:start":
            for (const item of event.delegations || []) {
                /* the server names each instance (implementation#1, implementation#1.2 ...) */
                agentNode(state, item.scope || `${item.agent}#${(event.depth || 0) + 1}`, (event.depth || 0) + 1, {
                    name: item.agent,
                    task: item.task,
                    parent: event.parent,
                    parentScope: event.parent_scope,
                    delegationId: item.id
                });
            }
            return true;

        case "delegation:graph":
            agentNode(
                state,
                event.parent_scope || event.parent,
                Math.max(0, (event.depth || 1) - 1)
            ).delegationShape = event.shape;
            return true;

        case "hook:start": {
            const key = `${event.phase}:${event.id}`;
            state.hooks.set(key, { ...event, status: "running", summary: null });
            if (!state.hookOrder.includes(key)) state.hookOrder.push(key);
            return true;
        }

        case "hook:end": {
            const key = `${event.phase}:${event.id}`;
            const before = state.hooks.get(key) || {};
            state.hooks.set(key, {
                ...before,
                ...event,
                hook_type: event.hook_type || before.hook_type,
                status: event.status || (event.ok ? "done" : "failed")
            });
            if (!state.hookOrder.includes(key)) state.hookOrder.push(key);
            return true;
        }

        case "tool:graph":
            graphNode(state, event).maxParallel = event.max_parallel;
            return true;

        case "tool:start": {
            const graph = graphNode(state, event);
            const call = {
                key: event.call_key,
                id: event.id,
                agent: event.agent,
                name: event.name,
                graph_id: graph.id,
                wave: event.wave ?? null,
                iteration: event.iteration ?? null,
                depends_on: event.depends_on || [],
                argumentsPreview:
                    event.arguments_preview ?? JSON.stringify(event.arguments ?? {}, null, 2),
                startedAt: event.at ?? null,
                status: "running"
            };
            graph.calls.set(call.id, call);
            if (!graph.order.includes(call.id)) graph.order.push(call.id);
            if (call.key) state.calls.set(call.key, call);
            return true;
        }

        case "tool:end": {
            const graph = graphNode(state, event);
            const call = graph.calls.get(event.id) || {
                id: event.id,
                agent: event.agent,
                name: event.name,
                graph_id: graph.id,
                depends_on: [],
                argumentsPreview: "{}"
            };

            call.key = event.call_key || call.key;

            /* a non-zero exit code or a warning is not a clean success */
            call.status = !event.success
                ? "failed"
                : event.exit_code ? "exit" : event.warning ? "warned" : "done";

            call.exitCode = event.exit_code ?? null;
            call.warning = event.warning || null;
            call.duration = event.duration_ms;
            /* "ran alongside" is measured on the executor's own start when known */
            call.startedAt = event.started_at ?? call.startedAt ?? event.at ?? null;
            call.finishedAt = event.at ?? call.finishedAt ?? null;
            call.wave = event.wave ?? call.wave ?? null;
            call.iteration = event.iteration ?? call.iteration ?? null;
            call.resultPreview = event.result_preview ?? null;
            call.resultChars = event.result_chars ?? null;
            call.error = event.error || null;

            graph.calls.set(call.id, call);
            if (!graph.order.includes(call.id)) graph.order.push(call.id);
            if (call.key) state.calls.set(call.key, call);
            return true;
        }

        case "delegation:end":
            /* a delegation that failed before its agent existed: the parent carries it */
            if (!event.success) {
                agentNode(state, event.parent_scope || event.parent || "main_agent").loops.push({
                    outcome: "stopped",
                    repeats: 1,
                    signature: `delegation ${event.id} to ${event.agent}: ${event.error}`
                });
                return true;
            }
            return false;

        case "run:loop":
            state.loops.push(event);
            agentNode(state, event.scope || event.agent || "main_agent").loops.push(event);
            return true;

        case "skill:read": {
            const agent = agentNode(state, event.agent || "main_agent");
            const label = `${event.skill} · ${event.resource}`;
            agent.skills = agent.skills || [];
            if (!agent.skills.includes(label)) agent.skills.push(label);
            return true;
        }

        case "skill:loaded": {
            const agent = agentNode(state, event.scope || event.agent || "main_agent");
            agent.skills = agent.skills || [];
            for (const name of event.skills || []) {
                if (!agent.skills.includes(name)) agent.skills.push(name);
            }
            return true;
        }

        case "report:mismatch": {
            const problems = event.problems || [];
            agentNode(state, event.agent || "main_agent").loops.push({
                outcome: "stopped",
                repeats: problems.length,
                signature: `answer claimed work that never ran: ${problems.join("; ")}`
            });
            return true;
        }

        case "request:start":
        case "request:end": {
            const node = requestNode(state, event);
            if (!node) return false;
            countRequest(node, event);
            return true;
        }

        case "run:malformed":
            /* an unreadable answer is a debugging fact on the agent that produced it */
            agentNode(state, event.scope || event.agent || "main_agent").loops.push({
                outcome: event.outcome === "stopped" ? "malformed_stopped" : "malformed",
                repeats: event.attempt,
                signature: event.reason,
                reason: event.reason
            });
            return true;

        default:
            return false;
    }
}
