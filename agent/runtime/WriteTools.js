"use strict";

/*
|--------------------------------------------------------------------------
| Project write tools (RT-17 / RT-18)
|--------------------------------------------------------------------------
|
| One list of the tools that write project files, and one way to read the
| paths a successful call wrote. The plan progress sync (PlanProgressSync)
| and the orchestrator's direct-write notice (RunState) both use it, so the
| two can never disagree about what counts as a write again.
|
| Results are read in the shape the tool graph really produces:
| {id, name, success, result: {path | files: [{path}]}}, with the call's
| own arguments.path as the fallback.
|--------------------------------------------------------------------------
*/

const WRITE_TOOLS = Object.freeze(new Set(["fs_write", "fs_edit", "apply_patch"]));


function argumentsOf(call) {

    if (!call || typeof call !== "object") return null;

    let args = call.arguments !== undefined
        ? call.arguments
        : call.function && call.function.arguments;

    if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { args = null; }
    }

    return args && typeof args === "object" ? args : null;
}


const isPath = value => typeof value === "string" && value.trim() !== "";


/* the paths one successful write wrote, newest knowledge first, deduplicated */
function pathsOf(call, result) {

    const name = (result && result.name) || (call && call.name);

    if (!WRITE_TOOLS.has(name) || !result || result.success !== true) {
        return [];
    }

    const inner = result.result && typeof result.result === "object" ? result.result : {};
    const args = argumentsOf(call);
    const found = [];

    if (Array.isArray(inner.files)) {
        for (const file of inner.files) {
            if (file && isPath(file.path) && file.operation !== "delete") found.push(file.path);
        }
    }

    for (const candidate of [inner.path, args && args.path, args && args.file, result.path]) {
        if (isPath(candidate)) {
            found.push(candidate);
            break;
        }
    }

    return [...new Set(found.map(value => value.trim()))];
}


/*
| Every path written by a batch: results are matched to their calls by id
| when they carry one, by position otherwise.
*/
function writtenPaths(toolCalls, results) {

    const calls = Array.isArray(toolCalls) ? toolCalls : [];
    const byId = new Map(calls.filter(call => call && call.id !== undefined).map(call => [call.id, call]));
    const paths = [];

    (Array.isArray(results) ? results : []).forEach((result, index) => {

        const call = (result && result.id !== undefined && byId.get(result.id)) || calls[index] || null;

        paths.push(...pathsOf(call, result));
    });

    return [...new Set(paths)];
}


module.exports = { WRITE_TOOLS, pathsOf, writtenPaths, argumentsOf };
