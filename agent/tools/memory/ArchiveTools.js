"use strict";

/*
|--------------------------------------------------------------------------
| Archive tools — EXECUTION_PLAN Phase 19
|--------------------------------------------------------------------------
*/

const archive = require("../../persistence/ArchiveRepository");

const events = require("../../events");

const ToolContext = require("../ToolContext");


/*
| Diagnostic counter for the retrieval-loop finding: a run that keeps
| calling archive_search is re-fetching what context folding already
| swallowed instead of continuing the task. After the per-run limit the
| tool result itself tells the model to stop searching.
*/

const LOOP = Object.freeze({
    archiveSearchLimit: 8
});

const ARCHIVE_SEARCH_LIMIT = LOOP.archiveSearchLimit;

const searchesByRun = new Map();


function countSearch(runId) {

    if (!runId) {
        return 1;
    }

    if (searchesByRun.size > 512) {
        searchesByRun.clear();
    }

    const next = (searchesByRun.get(runId) || 0) + 1;

    searchesByRun.set(runId, next);

    return next;
}


function archive_search(args = {}, context) {

    const ctx = ToolContext.from(context);

    const searches = countSearch(ctx.runId);

    if (searches === ARCHIVE_SEARCH_LIMIT + 1) {

        events.emit("context:archive_loop", {
            agent: ctx.agent || "main_agent",
            run_id: ctx.runId || null,
            searches,
            limit: ARCHIVE_SEARCH_LIMIT
        });
    }

    const found =
        archive.searchArchive(
            args.query || "",
            {
                limit: args.limit,
                kind: args.kind,
                agent: args.agent,
                tool: args.tool,
                min_importance: args.min_importance,
                root: ctx
            }
        );

    /*
    | Bodies are deliberately left on disk. A search that returned them
    | would be a second way to blow the context budget.
    */

    return {
        query: found.query,

        searched: found.searched,

        matches: found.matches,

        returned: found.results.length,

        results:
            found.results.map(record => ({
                id: record.id,
                ts: record.ts,
                agent: record.agent,
                tool: record.tool,
                kind: record.kind,
                title: record.title,
                summary: record.summary,
                error: record.error || undefined,
                importance: record.importance,
                seen: record.seen,
                chars: record.chars,
                score: record.score
            })),

        note: searches > ARCHIVE_SEARCH_LIMIT
            ? `archive_search has been called ${searches} times this run (limit ${
                ARCHIVE_SEARCH_LIMIT
            }). Stop searching: the earlier results already cover what the archive holds. Work with them, or continue the task; repeated searching will not add new information.`
            : "Call archive_get with the ids you actually need to read a full record."
    };
}


function archive_get(args = {}, context) {

    const ids =
        Array.isArray(args.ids)
            ? args.ids
            : args.id
                ? [args.id]
                : [];

    if (ids.length === 0) {

        throw new Error(
            "archive_get needs ids: search first with archive_search."
        );
    }

    const ctx = ToolContext.from(context);

    const found =
        archive.getRecords(ids, { root: ctx });

    return {
        records:
            found.records.map(record => ({
                id: record.id,
                ts: record.ts,
                agent: record.agent,
                tool: record.tool,
                kind: record.kind,
                title: record.title,
                importance: record.importance,
                seen: record.seen,
                body: record.body
            })),

        missing:
            found.missing
    };
}


module.exports = {
    ARCHIVE_SEARCH_LIMIT,
    archive_search,
    archive_get
};
