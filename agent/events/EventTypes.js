"use strict";

/*
| Stable business event names — EXECUTION_PLAN Phase 27.
| The list is additive: consumers may ignore a new event, but an existing
| name must never be renamed or removed during the migration.
*/

const EVENT_TYPES = Object.freeze([
    "action:repaired",
    "agent:action",
    "agent:end",
    "agent:iteration",
    "agent:response",
    "agent:start",
    "agent:thinking",
    "approval:request",
    "approval:resolved",
    "context:compacted",
    "context:archive_loop",
    "context:memory",
    "delegation:end",
    "delegation:graph",
    "delegation:start",
    "discussion:error",
    "discussion:finish",
    "discussion:message",
    "discussion:observer",
    "discussion:round",
    "discussion:start",
    "endpoint:degraded",
    "git:report",
    "hook:end",
    "hook:phase:end",
    "hook:phase:start",
    "hook:start",
    "mcp:added",
    "mcp:call",
    "mcp:connected",
    "mcp:disconnected",
    "mcp:elicitation",
    "mcp:elicitation_resolved",
    "mcp:install",
    "mcp:problem",
    "mcp:progress",
    "mcp:reconnected",
    "mcp:removed",
    "mcp:result",
    "mcp:sampling",
    "mcp:unavailable",
    "model:delta",
    "plan:autoroute:end",
    "plan:autoroute:start",
    "plan:step_synced",
    "plan:stale",
    "policy:decision",
    "process:orphans",
    "project:clone",
    "queue:changed",
    "registry:loaded",
    "report:mismatch",
    "request:end",
    "request:rate_wait",
    "request:rate_clear",
    "request:start",
    "response:empty",
    "response:repaired",
    "run:auto_continue",
    "run:auto_stopped",
    "run:budget_warning",
    "run:continue",
    "run:correction",
    "run:cost",
    "run:cost_cap",
    "run:deadline",
    "run:delegation_hint",
    "run:end",
    "run:error",
    "run:goal",
    "run:interim_final",
    "run:loop",
    "run:malformed",
    "run:nudge",
    "run:plan_only_detected",
    "run:queued",
    "run:snapshot",
    "run:start",
    "run:status",
    "run:winddown",
    "run:winddown_failed",
    "run:wrapup",
    "schedule:run",
    "secret:changed",
    "session:approval_mode",
    "session:cleared",
    "session:interrupted",
    "session:message",
    "session:rewound",
    "session:switched",
    "settings:changed",
    "skill:loaded",
    "skill:read",
    "system:resources",
    "tool:arguments_ignored",
    "tool:end",
    "tool:graph",
    "tool:start",
    "update:status"
]);

const EVENT_TYPE_SET = new Set(EVENT_TYPES);

/*
| Live-only events: drawn by the console as they happen, never stored. They
| go out on the bus's "transient" channel instead of "event", so the event
| store, the journal, the logs and replays never see them (plan P5: a
| streamed answer is a few model:delta events a second).
*/
const TRANSIENT_EVENT_TYPES = new Set(["model:delta", "update:status"]);

function isKnownEventType(type) {
    return EVENT_TYPE_SET.has(type);
}

module.exports = {
    EVENT_TYPES,
    EVENT_TYPE_SET,
    TRANSIENT_EVENT_TYPES,
    isKnownEventType
};
