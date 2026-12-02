"use strict";

/*
|--------------------------------------------------------------------------
| Schedule tools (roadmap P5-07)
|--------------------------------------------------------------------------
|
| The agent lists, creates and deletes the scheduled jobs of the project
| it is working in, through the same store the console's Schedules panel
| uses; the console's scheduler picks a new job up on its next tick.
| Creating or deleting a job needs approval (policy: schedule_changes),
| because a job runs later with nobody watching. The project is the run's
| own: identity never travels as a tool argument.
*/

const ScheduleStore = require("../../schedule/ScheduleStore");
const ToolContext = require("../ToolContext");


function projectOf(context) {

    const ctx = ToolContext.from(context);
    const projectId = ctx ? ctx.projectId : null;

    if (!projectId) {
        throw new Error("scheduled jobs belong to a project: run this from a project's conversation");
    }

    return projectId;
}


async function schedule_list(args = {}, context) {

    const projectId = projectOf(context);

    return {
        jobs: ScheduleStore.list()
            .filter(job => job.project_id === projectId)
            .map(job => ScheduleStore.view(job))
    };
}


async function schedule_create(args = {}, context) {

    const job = ScheduleStore.create({
        name: args.name,
        cron: args.cron,
        timezone: args.timezone,
        task: args.task,
        missed: args.missed,
        approval: args.approval,
        project_id: projectOf(context)
    }, { createdBy: "agent" });

    const view = ScheduleStore.view(job);

    return {
        created: true,
        job: view,
        note: `The first run is at ${view.next_run_at} (${view.timezone}). The Schedules panel in the console shows it.`
    };
}


async function schedule_delete(args = {}, context) {

    const projectId = projectOf(context);
    const job = ScheduleStore.list().find(item => item.id === args.id && item.project_id === projectId);

    if (!job) {
        throw new Error(`no scheduled job "${args.id}" in this project; schedule_list lists them`);
    }

    ScheduleStore.remove(job.id);

    return { deleted: true, id: job.id, name: job.name };
}


module.exports = {
    schedule_list,
    schedule_create,
    schedule_delete
};
