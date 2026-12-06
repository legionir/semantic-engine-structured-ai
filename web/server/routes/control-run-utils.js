"use strict";

/* the id of the project a run without an explicit project runs in */
function defaultProjectIdOf(runtime) {

    try {
        const context = typeof runtime.resolveRunProjectContext === "function"
            ? runtime.resolveRunProjectContext({})
            : null;
        return (context && (context.projectId || (context.project && context.project.id))) || null;
    } catch {
        return null;
    }
}


/* is this tracked run the one the console's Stop button means? */
function isForegroundRun(run, state, defaultProjectId, conversations) {

    if (state.currentTurnId && run.turnId === state.currentTurnId) {
        return true;
    }

    const projectId = run.projectId || null;

    if (projectId === (state.projectId || null)) {
        return true;
    }

    if (!state.projectId && defaultProjectId && projectId === defaultProjectId) {

        /* a background conversation of that same project keeps running */
        const conv = conversations && typeof conversations.get === "function"
            ? conversations.get(projectId)
            : null;

        return !(conv && conv.background && run.turnId && conv.currentTurnId === run.turnId);
    }

    return false;
}

module.exports = { defaultProjectIdOf, isForegroundRun };
