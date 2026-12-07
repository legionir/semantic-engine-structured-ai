"use strict";

/*
|---------------------------------------------------------------------------
| Tool Load (RT-11, R6/R29)
|---------------------------------------------------------------------------
|
| Every request used to carry the whole catalogue (~60 tools, up to 45% of
| the prompt) even for a task that only reads and writes files. Tools are
| grouped, and in lean mode the groups a file task never needs stay out of
| the declarations.
|
| Lean never takes a tool away: a tool left out of the declarations is
| still executable when the model calls it (allowedTools keeps the full
| set), and a tool the conversation already used is always declared.
|---------------------------------------------------------------------------
*/

const CATEGORY_OF = Object.freeze({
    dashboard_widgets: "dashboard",
    dashboard_widget_save: "dashboard",
    dashboard_widget_remove: "dashboard",
    discussion_start: "discussion",
    mcp_add: "mcp_admin",
    mcp_remove: "mcp_admin",
    mcp_build: "mcp_admin",
    mcp_resources: "mcp_admin",
    mcp_prompts: "mcp_admin",
    schedule_list: "scheduling",
    schedule_create: "scheduling",
    schedule_delete: "scheduling"
});

/* the groups lean mode defers (nothing a read/write/run task needs) */
const DEFERRED_CATEGORIES = new Set(["dashboard", "discussion", "mcp_admin", "scheduling"]);


function categoryOf(name) {

    return CATEGORY_OF[name] || "core";
}


function isDeferred(name) {

    return DEFERRED_CATEGORIES.has(categoryOf(name));
}


function requestedCategories(history) {

    const userText = history
        .filter(message => message && message.role === "user" && message.runtime !== true)
        .map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? ""))
        .join("\n")
        .toLowerCase();

    const taskPatterns = {
        dashboard: /\b(dashboard|widget|chart|panel|visuali[sz]ation)\b/,
        discussion: /\b(discuss|discussion|brainstorm|roundtable|debate)\b/,
        mcp_admin: /\b(mcp|model context protocol|connector|tool server)\b/,
        scheduling: /\b(schedule|scheduling|reminder|remind\s+me|set\s+(a\s+)?reminder|recurring|automation|cron|calendar|daily|weekly|monthly|hourly|nightly|overnight|every\s+night|each\s+night|every\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(minutes?|hours?|days?|weeks?|months?)|each\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(minutes?|hours?|days?|weeks?|months?)|weekdays?|weekends?|every\s+(day|morning|evening|weekday|weekdays|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|each\s+(day|morning|evening|weekday|weekdays|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on\s+(weekdays|weekends))\b/
    };

    const requested = new Set();

    for (const [category, pattern] of Object.entries(taskPatterns)) {
        if (pattern.test(userText)) requested.add(category);
    }

    return requested;
}


/*
| The declarations for one request. `history` is the message array so far:
| any tool the conversation already called stays declared, whatever group
| it belongs to.
*/
function selectToolLoad(declarations, { mode = "full", history = [] } = {}) {

    if (!Array.isArray(declarations) || mode !== "lean") {
        return {
            declarations,
            deferred: []
        };
    }

    const used = new Set();

    for (const message of history) {

        const calls =
            message && Array.isArray(message.tool_calls)
                ? message.tool_calls
                : [];

        for (const call of calls) {

            const name =
                call?.function?.name || call?.name || null;

            if (name) {
                used.add(name);
            }
        }
    }

    const requested = requestedCategories(history);
    const kept = [];
    const deferred = [];

    for (const declaration of declarations) {

        const name = declaration?.function?.name || null;

        if (name && !used.has(name) && isDeferred(name) && !requested.has(categoryOf(name))) {
            deferred.push(name);
            continue;
        }

        kept.push(declaration);
    }

    return {
        declarations: kept,
        deferred
    };
}


module.exports = { CATEGORY_OF, DEFERRED_CATEGORIES, categoryOf, isDeferred, requestedCategories, selectToolLoad };
