"use strict";

/*
|--------------------------------------------------------------------------
| Plan progress for the conversation list (the home page's Continue card)
|--------------------------------------------------------------------------
|
| "step 5 of 8" from the project's plan, read the same way the console's
| snapshot reads it (runtime-context's currentPlanView through the
| project's own context). A project with no plan reports null, and any
| failure to resolve a project's context stays quiet.
|--------------------------------------------------------------------------
*/


function planProgress(runtime, projectId) {

    try {

        const view = projectId
            ? runtime.runWithProject(
                runtime.resolveRunProjectContext({ projectId }),
                () => runtime.currentPlanView()
            )
            : runtime.currentPlanView();

        if (!view || view.exists === false || !(view.steps > 0)) return null;

        return {
            done: view.done,
            total: view.steps,
            in_progress: view.in_progress,
            complete: view.complete === true
        };

    } catch {

        return null;
    }
}


module.exports = { planProgress };
