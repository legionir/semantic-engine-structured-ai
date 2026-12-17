"use strict";

const visibleActivity = new Set([
    "approval:request", "approval:resolved", "run:queued", "run:start", "run:end", "run:error",
    "plan:step_synced", "delegation:start", "delegation:end", "queue:changed", "context:memory"
]);
const statuses = new Set(["idle", "running", "complete", "completed", "done", "error", "failed", "paused", "planned", "cancelled"]);
const simpleName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function projectActivity(projectId, events, stored) {
    const rows = [];
    const seen = new Set();
    const candidates = [...events.slice(-200).reverse(), ...stored].filter(item =>
        item?.project_id === projectId && visibleActivity.has(item.type) &&
        Number.isSafeInteger(item.at) && item.at >= 0 && item.at <= 8640000000000000
    );
    candidates.sort((a, b) => b.at - a.at);
    for (const item of candidates) {
        const key = JSON.stringify(Number.isSafeInteger(item.seq) ? [item.type, item.at, item.seq] : [item.type, item.at,
            typeof item.run_id === "string" ? item.run_id : null,
            item.type.startsWith("approval:") && typeof item.id === "string" ? item.id : null]);
        if (seen.has(key)) continue;
        seen.add(key);
        // Only the approval-request event names its requesting agent.
        const actor = item.type === "approval:request" && typeof item.agent === "string" && simpleName.test(item.agent) ? item.agent : null;
        const decision = item.type === "approval:resolved" && typeof item.approved === "boolean" ?
            { decision: item.approved ? "approved" : "denied" } : {};
        rows.push({ project_id: projectId, ordinal: rows.length, type: item.type, at: item.at, actor, source: "console-project", ...decision });
        if (rows.length === 20) break;
    }
    return rows;
}

function summary(shared, record, claims) {
    const id = record.id;
    const { approvalStore, conversations, eventForClient, projectEventsFor, projectQueue, runtime, state } = shared;
    const conv = conversations.get(id);
    const live = conv && (conv.background || state.projectId !== id) ? conv : state.projectId === id ? state : null;
    const status = live ? live.status : "idle";
    const active = typeof runtime.runManager.activeRuns === "function" ? runtime.runManager.activeRuns() : [];
    let stored = [];
    try {
        const { dataRoot } = runtime.projects.createProjectContext(record);
        stored = runtime.eventstore.readProjectActivityTail(dataRoot)
            .map(event => eventForClient(event, { projectId: id, claims })).filter(Boolean);
    } catch {
        shared.logs?.warn("agent-os", "Could not read saved project activity; showing the current snapshot only.");
    }
    return {
        schemaVersion: 1,
        project_id: id,
        status: statuses.has(status) ? status : "unknown",
        queue_length: projectQueue.view(id).items.length,
        active_count: active.filter(run => run.projectId === id).length,
        approval_count: approvalStore.pendingValues().filter(item => item.project_id === id).length,
        events: projectActivity(id, projectEventsFor(id, claims), stored)
    };
}

module.exports = { summary };
