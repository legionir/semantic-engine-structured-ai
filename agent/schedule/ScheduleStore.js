"use strict";

/*
|--------------------------------------------------------------------------
| Scheduled jobs (roadmap P5-07)
|--------------------------------------------------------------------------
|
| One JSON file per workspace, beside the project registry:
|   <STRUCTURED_AI_ROOT>/.system/schedules/<workspace>.json
|   (<STRUCTURED_AI_DATA_HOME>/schedules.json when that is set)
|
| A job:
|   {
|     "id": "sch_3f9a1c2b",
|     "name": "Nightly tests",
|     "cron": "0 2 * * *",              five fields, read in `timezone`
|     "timezone": "Asia/Tehran",          IANA zone; default UTC
|     "project_id": "prj_…",              the conversation it runs in
|     "task": "Run the tests and …",      sent as the message
|     "enabled": true,
|     "missed": "skip" | "run_once",      a slot missed while the server was down
|     "approval": { "mode": "deny" | "auto" | "prompt",
|                   "threshold": "all" | "medium" | "high" },
|     "webhook": { "secret": "…" } | null,   POST …/hook with an HMAC signature
|     "created_at", "created_by", "cursor"  the last slot handled
|     "history": [ { at, trigger, status, detail } ]   newest last, ≤ 20
|   }
|
| The server's scheduler reads the file on every tick, so a job the agent
| saves with schedule_create is picked up without a restart.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const settings = require("../config");
const AtomicFile = require("../persistence/AtomicFile");
const Layout = require("../projects/Layout");
const Cron = require("./CronExpression");

const LIMITS = Object.freeze({ jobs: 100, name: 80, task: 8000, history: 20, detail: 300 });
const MODES = Object.freeze(["deny", "auto", "prompt"]);
const THRESHOLDS = Object.freeze(["all", "medium", "high"]);
const MISSED = Object.freeze(["skip", "run_once"]);
const DEFAULT_APPROVAL = Object.freeze({ mode: "deny", threshold: "medium" });


function filePath() {

    const home = settings.get("STRUCTURED_AI_DATA_HOME");

    return home
        ? path.join(path.resolve(home), "schedules.json")
        : path.join(Layout.systemDir(), "schedules", `${Layout.workspaceName()}.json`);
}


function bad(message) {

    return Object.assign(new Error(message), { status: 400 });
}


function readAll() {

    let parsed;

    try {
        parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw Object.assign(new Error(`the schedules file cannot be read: ${error.message}`), { status: 500 });
    }

    return Array.isArray(parsed && parsed.jobs) ? parsed.jobs : [];
}


function writeAll(jobs) {

    AtomicFile.writeFile(filePath(), `${JSON.stringify({ version: 1, jobs }, null, 2)}\n`, { mode: 0o600 });
}


function text(value, name, max, { required = false } = {}) {

    if (value === undefined || value === null || value === "") {
        if (required) throw bad(`${name} is required`);
        return null;
    }

    if (typeof value !== "string") throw bad(`${name} must be text`);

    const trimmed = value.trim();

    if (required && !trimmed) throw bad(`${name} is required`);
    if (trimmed.length > max) throw bad(`${name} is longer than ${max} characters`);

    return trimmed;
}


function approvalOf(value, current = DEFAULT_APPROVAL) {

    if (value === undefined || value === null) return { ...current };
    if (typeof value !== "object") throw bad("approval must be { mode, threshold }");

    const mode = value.mode ?? current.mode;
    const threshold = value.threshold ?? current.threshold;

    if (!MODES.includes(mode)) throw bad(`approval.mode must be one of ${MODES.join(", ")}`);
    if (!THRESHOLDS.includes(threshold)) throw bad(`approval.threshold must be one of ${THRESHOLDS.join(", ")}`);

    return { mode, threshold };
}


/* the fields a caller may set, validated; `current` is the job being changed */
function normalize(input, current = null) {

    if (!input || typeof input !== "object") throw bad("a job is an object");

    const pick = (key, fallback) => (input[key] === undefined ? fallback : input[key]);
    const timezone = text(pick("timezone", current?.timezone), "timezone", 64) || "UTC";
    const cron = Cron.validate(text(pick("cron", current?.cron), "cron", 120, { required: true }), timezone);
    const missed = pick("missed", current?.missed || "skip");

    if (!MISSED.includes(missed)) throw bad(`missed must be one of ${MISSED.join(", ")}`);

    const enabled = pick("enabled", current ? current.enabled : true);

    if (typeof enabled !== "boolean") throw bad("enabled must be true or false");

    return {
        name: text(pick("name", current?.name), "name", LIMITS.name, { required: true }),
        cron,
        timezone,
        project_id: text(pick("project_id", current?.project_id), "project_id", 120, { required: true }),
        task: text(pick("task", current?.task), "task", LIMITS.task, { required: true }),
        enabled,
        missed,
        approval: approvalOf(input.approval, current?.approval)
    };
}


/* the next slot of a job after `after` (ms), or null */
function nextRun(job, after = Date.now()) {

    return job && job.enabled !== false ? Cron.next(job.cron, after, job.timezone || "UTC") : null;
}


/* what a job looks like from outside: the webhook secret is never shown again */
function view(job, { now = Date.now(), running = false } = {}) {

    const next = nextRun(job, now);

    return {
        id: job.id,
        name: job.name,
        cron: job.cron,
        timezone: job.timezone,
        project_id: job.project_id,
        task: job.task,
        enabled: job.enabled,
        missed: job.missed,
        approval: job.approval,
        webhook: Boolean(job.webhook && job.webhook.secret),
        created_at: job.created_at,
        created_by: job.created_by,
        next_run_at: next ? new Date(next).toISOString() : null,
        last_run: (job.history || []).at(-1) || null,
        history: job.history || [],
        running
    };
}


function list() {

    return readAll();
}


function get(id) {

    return readAll().find(job => job.id === id) || null;
}


function create(input, { createdBy = "console", now = Date.now() } = {}) {

    const jobs = readAll();

    if (jobs.length >= LIMITS.jobs) throw bad(`at most ${LIMITS.jobs} scheduled jobs`);

    const job = {
        id: `sch_${crypto.randomBytes(4).toString("hex")}`,
        ...normalize(input),
        webhook: null,
        created_at: new Date(now).toISOString(),
        created_by: createdBy,
        /* the first slot is the next one after now, not one already past */
        cursor: new Date(now).toISOString(),
        history: []
    };

    writeAll([...jobs, job]);

    return job;
}


function mutate(id, change) {

    const jobs = readAll();
    const index = jobs.findIndex(job => job.id === id);

    if (index === -1) throw Object.assign(new Error(`no scheduled job "${id}"`), { status: 404 });

    const job = change({ ...jobs[index] });

    jobs[index] = job;
    writeAll(jobs);

    return job;
}


function update(id, input) {

    return mutate(id, job => {

        const next = { ...job, ...normalize({ ...input, approval: input?.approval }, job) };

        /* a job switched back on starts from now, not from the slots it slept through */
        if (input && input.enabled === true && job.enabled === false) next.cursor = new Date().toISOString();

        return next;
    });
}


function remove(id) {

    const jobs = readAll();
    const kept = jobs.filter(job => job.id !== id);

    if (kept.length === jobs.length) return false;

    writeAll(kept);

    return true;
}


/* turns the webhook on (a new secret, returned once) or off */
function setWebhook(id, enabled) {

    let secret = null;

    mutate(id, job => {
        secret = enabled ? crypto.randomBytes(24).toString("hex") : null;
        return { ...job, webhook: secret ? { secret } : null };
    });

    return secret;
}


function setCursor(id, at) {

    return mutate(id, job => ({ ...job, cursor: new Date(at).toISOString() }));
}


function recordRun(id, { trigger, status, detail = null, at = Date.now() }) {

    return mutate(id, job => ({
        ...job,
        history: [...(job.history || []), {
            at: new Date(at).toISOString(),
            trigger,
            status,
            ...(detail ? { detail: String(detail).slice(0, LIMITS.detail) } : {})
        }].slice(-LIMITS.history)
    }));
}


// The HMAC identifies the authenticated body. Provider delivery headers are
// not covered by this signature and cannot be used as the deduplication key.
const DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT_DELIVERIES = 1024;

function deliveryKey(signature) {
    return crypto.createHash("sha256").update(signature.trim()).digest("hex");
}

function claimDelivery(id, signature, now = Date.now()) {
    let result = null;
    mutate(id, job => {
        const key = deliveryKey(signature);
        const deliveries = (job.webhook?.deliveries || []).filter(item => item.at > now - DELIVERY_TTL_MS);
        const previous = deliveries.find(item => item.key === key);
        if (previous) {
            result = previous.result || { started: false, reason: "the delivery was already accepted" };
            return job;
        }
        if (deliveries.length >= MAX_RECENT_DELIVERIES) {
            throw Object.assign(new Error("Too many distinct deliveries for this schedule."), { status: 429 });
        }
        return { ...job, webhook: { ...job.webhook, deliveries: [...deliveries, { key, at: now }] } };
    });
    return result;
}

function recordDeliveryResult(id, signature, result) {
    const key = deliveryKey(signature);
    mutate(id, job => ({
        ...job,
        webhook: job.webhook ? {
            ...job.webhook,
            deliveries: (job.webhook.deliveries || []).map(item => item.key === key ? { ...item, result } : item)
        } : null
    }));
}


/* a GitHub-style "sha256=<hex>" HMAC of the raw body, compared in constant time */
function verifySignature(job, body, signature) {

    const secret = job && job.webhook && job.webhook.secret;

    if (!secret || typeof signature !== "string") return false;

    const expected = `sha256=${crypto.createHmac("sha256", secret).update(body || "").digest("hex")}`;
    const given = Buffer.from(signature.trim());
    const wanted = Buffer.from(expected);

    return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}


module.exports = {
    filePath,
    list,
    get,
    create,
    update,
    remove,
    setWebhook,
    setCursor,
    recordRun,
    nextRun,
    view,
    verifySignature,
    claimDelivery,
    recordDeliveryResult
};
