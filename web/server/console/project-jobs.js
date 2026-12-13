"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../agent");

const MAX_TRACKED = 4096;
const terminal = new Set(["done", "failed", "cancelled"]);
const stores = new WeakMap();

function jobFile(shared) {
    const home = shared.runtime?.settings?.get("STRUCTURED_AI_DATA_HOME");
    return home ? path.resolve(home, "console-jobs.json")
        : path.join(core.Layout.systemDir(), "console-jobs", `${core.Layout.workspaceName()}.json`);
}

function readRecords(file) {
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") return new Map();
        throw new Error("Cannot load the console job tracker.", { cause: error });
    }
    if (parsed?.version !== 1 || !Array.isArray(parsed.records) || parsed.records.length > MAX_TRACKED) {
        throw new Error("Invalid console job tracker.");
    }
    return new Map(parsed.records.map(record => [record.job_id, record]));
}

function jobsFor(shared) {
    const key = shared.state || shared;
    let jobs = stores.get(key);
    if (jobs) return jobs;
    const file = jobFile(shared);
    let records = readRecords(file);
    const save = next => {
        core.AtomicFile.writeFile(file, `${JSON.stringify({ version: 1, records: [...next.values()] })}\n`, { mode: 0o600, syncDir: true });
        records = next;
    };
    const update = next => {
        try {
            save(next);
        } catch (error) {
            records = next;
            core.LogStore.logs.error("task", "Could not persist console job status.", { message: error.message });
        }
    };
    jobs = {
        create(projectId, status) {
            const next = new Map(records);
            if (next.size >= MAX_TRACKED) {
                for (const record of records.values()) {
                    if (terminal.has(record.status) && record.finished_at < Date.now() - 3600000) next.delete(record.job_id);
                }
            }
            if (next.size >= MAX_TRACKED) throw Object.assign(new Error("The job tracker is full."), { status: 429 });
            const id = randomUUID();
            next.set(id, { job_id: id, project_id: projectId, status, run_id: null });
            save(next);
            return id;
        },
        update(id, status, runId) {
            const job = records.get(id);
            if (!job || terminal.has(job.status)) return;
            if (job.status === status && (!runId || job.run_id === runId)) return;
            const next = new Map(records);
            next.set(id, { ...job, status: status || job.status, run_id: runId || job.run_id,
                ...(terminal.has(status) ? { finished_at: Date.now() } : {}) });
            update(next);
        },
        discard(id) {
            if (!records.has(id)) return;
            const next = new Map(records);
            next.delete(id);
            update(next);
        },
        get(projectId, id) {
            const job = records.get(id);
            if (!job || job.project_id !== projectId) return null;
            const { finished_at, ...view } = job;
            return view;
        },
        finishRecovery(restored) {
            const next = new Map(records);
            let changed = false;
            for (const job of records.values()) {
                if (terminal.has(job.status)) continue;
                if (job.status === "queued" && restored.has(job.job_id)) continue;
                next.set(job.job_id, { ...job, status: "failed", finished_at: Date.now() });
                changed = true;
            }
            if (changed) save(next);
        }
    };
    stores.set(key, jobs);
    return jobs;
}

module.exports = jobsFor;
