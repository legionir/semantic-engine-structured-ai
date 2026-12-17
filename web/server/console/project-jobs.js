"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../agent");

const MAX_TRACKED = 4096;
const MAX_PENDING_ADMISSIONS = 64;
const terminal = new Set(["done", "failed", "cancelled", "planned"]);
const displayStatuses = new Set([...terminal, "queued", "running"]);
const viewLimit = 20;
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
    let tail = Promise.resolve();
    let admissions = 0;
    /* The queue serializes both the transition and write. Computing a
       snapshot before its turn would lose concurrent admissions. */
    const serialize = next => `${JSON.stringify({ version: 1, records: [...next.values()] })}\n`;
    const options = { mode: 0o600, syncDir: true };
    const enqueue = change => {
        const pending = tail.then(change);
        tail = core.BestEffort.settle(pending);
        return pending;
    };
    const save = async next => {
        await core.AtomicFile.writeFileAsync(file, serialize(next), options);
        records = next;
    };
    const update = async next => {
        try {
            await save(next);
        } catch (error) {
            records = next;
            core.LogStore.logs.error("task", "Could not persist console job status.", { message: error.message });
        }
    };
    jobs = {
        async create(projectId, status) {
            if (admissions >= MAX_PENDING_ADMISSIONS) {
                throw Object.assign(new Error("The job tracker is busy. Try again shortly."), { status: 503 });
            }
            admissions++;
            try {
                return await enqueue(async () => {
                    const next = new Map(records);
                    if (next.size >= MAX_TRACKED) {
                        for (const record of records.values()) {
                            if (terminal.has(record.status) && record.finished_at < Date.now() - 3600000) next.delete(record.job_id);
                        }
                    }
                    if (next.size >= MAX_TRACKED) throw Object.assign(new Error("The job tracker is full."), { status: 429 });
                    const id = randomUUID();
                    next.set(id, { job_id: id, project_id: projectId, status, run_id: null });
                    await save(next);
                    return id;
                });
            } finally {
                admissions--;
            }
        },
        update(id, status, runId, errorCode) {
            if (!id) return;
            return enqueue(() => {
                const job = records.get(id);
                if (!job || terminal.has(job.status)) return;
                if (job.status === status && (!runId || job.run_id === runId) && !errorCode) return;
                const next = new Map(records);
                next.set(id, { ...job, status: status || job.status, run_id: runId || job.run_id,
                    ...(terminal.has(status) ? { finished_at: Date.now() } : {}),
                    ...(errorCode ? { error_code: errorCode } : {}) });
                return update(next);
            });
        },
        discard(id) {
            if (!id) return;
            return enqueue(() => {
                if (!records.has(id)) return;
                const next = new Map(records);
                next.delete(id);
                return update(next);
            });
        },
        flush() {
            return tail;
        },
        get(projectId, id) {
            const job = records.get(id);
            if (!job || job.project_id !== projectId) return null;
            const { finished_at, ...view } = job;
            return view;
        },
        view(projectId) {
            const rows = [];
            const matching = [...records.values()].reverse();
            for (const job of matching) {
                if (job.project_id !== projectId || !displayStatuses.has(job.status) || typeof job.job_id !== "string" || !/^[a-f0-9-]{36}$/.test(job.job_id)) continue;
                rows.push({ project_id: projectId, job_id: job.job_id, status: job.status });
                if (rows.length > viewLimit) break;
            }
            return { schemaVersion: 1, project_id: projectId, jobs: rows.slice(0, viewLimit), truncated: rows.length > viewLimit };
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
            /* Recovery runs once, before the server can accept requests. */
            if (changed) {
                core.AtomicFile.writeFile(file, serialize(next), options);
                records = next;
            }
        }
    };
    stores.set(key, jobs);
    return jobs;
}

module.exports = jobsFor;
