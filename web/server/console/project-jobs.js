"use strict";

const { randomUUID } = require("node:crypto");

const MAX_TRACKED = 4096;
const terminal = new Set(["done", "failed", "cancelled"]);
const stores = new WeakMap();

function jobsFor(shared) {
    const owner = shared.state || shared;
    let jobs = stores.get(owner);
    if (jobs) return jobs;
    const records = new Map();
    jobs = {
        create(projectId, status) {
            if (records.size >= MAX_TRACKED) {
                const prune = [...records.values()].filter(r => terminal.has(r.status) && r.finished_at < Date.now() - 3600000);
                for (const record of prune) records.delete(record.job_id);
            }
            if (records.size >= MAX_TRACKED) throw Object.assign(new Error("The job tracker is full."), { status: 429 });
            const id = randomUUID();
            records.set(id, { job_id: id, project_id: projectId, status, run_id: null });
            return id;
        },
        update(id, status, runId) {
            const job = records.get(id);
            if (!job || terminal.has(job.status)) return;
            if (status) job.status = status;
            if (runId) job.run_id = runId;
            if (terminal.has(job.status)) job.finished_at = Date.now();
        },
        discard(id) { records.delete(id); },
        get(projectId, id) {
            const job = records.get(id);
            if (!job || job.project_id !== projectId) return null;
            const { finished_at, ...view } = job;
            return view;
        }
    };
    stores.set(owner, jobs);
    return jobs;
}

module.exports = jobsFor;
