"use strict";

const visibleActivity = new Set([
    "approval:request", "approval:resolved", "run:queued", "run:start", "run:end", "run:error",
    "plan:step_synced", "delegation:start", "delegation:end", "queue:changed", "context:memory"
]);
const statuses = new Set(["idle", "running", "complete", "completed", "done", "error", "failed", "paused", "planned", "cancelled"]);
const simpleName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function projectActivity(projectId, events) {
    const rows = [];
    const seen = new Set();
    for (let i = events.length - 1; i >= 0 && i >= events.length - 200; i--) {
        const item = events[i];
        if (item?.project_id !== projectId || !visibleActivity.has(item.type) ||
            !Number.isSafeInteger(item.at) || item.at < 0 || item.at > 8640000000000000) continue;
        const key = `${item.type}:${Number.isSafeInteger(item.seq) ? item.seq : item.at}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // Only the approval-request event contract names the agent who asked.
        const actor = item.type === "approval:request" && typeof item.agent === "string" && simpleName.test(item.agent) ? item.agent : null;
        rows.push({ project_id: projectId, ordinal: rows.length, type: item.type, at: item.at, actor, source: "console-project" });
        if (rows.length === 20) break;
    }
    return rows;
}

function summary(shared, id, claims) {
    const { approvalStore, conversations, projectEventsFor, projectQueue, runtime, state } = shared;
    const conv = conversations.get(id);
    const live = conv && (conv.background || state.projectId !== id) ? conv : state.projectId === id ? state : null;
    const status = live ? live.status : "idle";
    const active = typeof runtime.runManager.activeRuns === "function" ? runtime.runManager.activeRuns() : [];
    return {
        schemaVersion: 1,
        project_id: id,
        status: statuses.has(status) ? status : "unknown",
        queue_length: projectQueue.view(id).items.length,
        active_count: active.filter(run => run.projectId === id).length,
        approval_count: approvalStore.pendingValues().filter(item => item.project_id === id).length,
        events: projectActivity(id, projectEventsFor(id, claims))
    };
}

module.exports = { summary };
