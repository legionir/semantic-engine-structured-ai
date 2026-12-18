#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const catalog = require("../agent/os/Catalog");
const { validate } = require("../agent/os/Contracts");
const queue = require("../agent/os/TaskStore");
const runner = require("../agent/os/TaskRunner");
const { report, trace } = require("../agent/os/TaskReport");
const { watchQueue } = require("../agent/os/WorkerDaemon");
const backup = require("../agent/os/Backup");
const { diagnostic } = require("../agent/os/Doctor");
const { runMigration } = require("../agent/os/StoreMigration");
const { registry, parseRegistryArgs } = require("../agent/os/RegistryView");
const { manifestForWidget } = require("../agent/os/WidgetImport");
const { planWidgetImport } = require("../agent/os/WidgetMigrationPlan");
const { reviewWidgetCopy, applyWidgetCopy } = require("../agent/os/WidgetReviewedCopy");

const LIMIT = 64 * 1024;
const usage = "Usage: node bin/agent-os-catalog.js DIRECTORY list|status|tasks|work-once|worker|doctor; DIRECTORY validate|register|preview-rollback|rollback|remove|enable|disable|check-service|grant-service|revoke-service|queue-validation MANIFEST.json [--priority N --ready-at-ms N --request-id ID --hold-for-review true --max-attempts N --retry-base-ms N --retry-max-ms N]; DIRECTORY report|trace|pause|resume|cancel|approve-review|refuse-review TASK_ID; DIRECTORY backup|verify-backup *.agent-os-backup.json; PARENT restore *.agent-os-backup.json [--expect-file-sha256 SHA256]; DIRECTORY migrate [--apply]; DIRECTORY registry [--q QUERY --scope KIND --scope-id ID --offset N --limit N]; DIRECTORY register|rollback|remove|enable|disable MANIFEST.json --expect-lifecycle EVENT_ID; DIRECTORY rollback MANIFEST.json --expect-review REVIEW_SHA256; DIRECTORY wake TASK_ID EVENT_ID; DIRECTORY import-widget WIDGET.json [--version VERSION]; DIRECTORY plan-widget-import WIDGETS_DIRECTORY [--version VERSION]; DIRECTORY review-widget-copy OFFLINE_WIDGETS VERSION WIDGET_ID [WIDGET_ID ...]; DIRECTORY apply-widget-copy OFFLINE_WIDGETS VERSION REVIEW_SHA256 WIDGET_ID [WIDGET_ID ...]";

async function loadManifest(file) {
    const stream = fs.createReadStream(file, { highWaterMark: LIMIT });
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
        size += chunk.length;
        if (size > LIMIT) throw new Error("Manifest exceeds 64 KiB.");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function enqueueOptions(args) {
    const options = {};
    const retry = new Map([["--max-attempts", "maxAttempts"], ["--retry-base-ms", "baseMs"], ["--retry-max-ms", "maxMs"]]);
    const fields = new Map([["--priority", "priority"], ["--ready-at-ms", "readyAt"], ["--request-id", "requestId"], ["--hold-for-review", "holdForReview"]]);
    if (args.length % 2) throw new Error(usage);
    for (let i = 0; i < args.length; i += 2) {
        const retryKey = retry.get(args[i]);
        const key = retryKey ?? fields.get(args[i]);
        const target = retryKey ? (options.retryPolicy ??= {}) : options;
        if (!key || Object.hasOwn(target, key)) throw new Error(usage);
        const value = args[i + 1];
        if (key === "holdForReview") {
            if (value !== "true" && value !== "false") throw new Error(usage);
            target[key] = value === "true";
        } else {
            if (key !== "requestId" && !/^(0|[1-9][0-9]{0,14})$/.test(value)) throw new Error(usage);
            target[key] = key === "requestId" ? value : Number(value);
        }
    }
    return options;
}

async function main([directory, operation, input, ...rest]) {
    if (directory && operation === "registry") return registry(path.resolve(directory), parseRegistryArgs(input === undefined ? [] : [input, ...rest]));
    if (directory && operation === "migrate" && rest.length === 0 && (input === undefined || input === "--apply")) {
        return runMigration(path.resolve(directory), { apply: input === "--apply" });
    }
    if (directory && operation === "plan-widget-import" && input) {
        if (rest.length !== 0 && (rest.length !== 2 || rest[0] !== "--version")) throw new Error(usage);
        return planWidgetImport(path.resolve(input), path.resolve(directory), rest[1]);
    }
    if (directory && operation === "review-widget-copy" && input && rest.length >= 2) {
        const [version, ...ids] = rest;
        return reviewWidgetCopy(path.resolve(input), path.resolve(directory), version, ids);
    }
    if (directory && operation === "apply-widget-copy" && input && rest.length >= 3) {
        const [version, expected, ...ids] = rest;
        return applyWidgetCopy(path.resolve(input), path.resolve(directory), version, ids, expected);
    }
    if (directory && operation === "import-widget" && input) {
        if (rest.length !== 0 && (rest.length !== 2 || rest[0] !== "--version")) throw new Error(usage);
        if (path.extname(input).toLowerCase() !== ".json") throw new Error(usage);
        const raw = await loadManifest(input);
        const idHint = path.basename(input, path.extname(input));
        const manifest = manifestForWidget(raw, idHint, rest[1]);
        return { packageId: manifest.id, result: catalog.register(path.resolve(directory), manifest, { actor: "local-operator", correlationId: randomUUID() }) };
    }
    if (directory && operation === "wake" && input && rest.length === 1) {
        return { changed: queue.requestWake(path.resolve(directory), input, rest[0]) };
    }
    if (directory && operation === "queue-validation" && input) {
        const options = enqueueOptions(rest);
        const manifest = await loadManifest(input);
        return { taskId: queue.enqueue(path.resolve(directory), manifest, options) };
    }
    const noArgument = ["list", "status", "tasks", "work-once", "worker", "doctor"];
    const controls = ["report", "trace", "pause", "resume", "cancel", "approve-review", "refuse-review"];
    const withManifest = ["validate", "register", "preview-rollback", "rollback", "remove", "enable", "disable", "check-service", "grant-service", "revoke-service"];
    const guardedLifecycle = ["register", "rollback", "remove", "enable", "disable"].includes(operation) && rest.length === 2 && rest[0] === "--expect-lifecycle";
    const reviewedRollback = operation === "rollback" && rest.length === 2 && rest[0] === "--expect-review";
    const guardedRestore = operation === "restore" && rest.length === 2 && rest[0] === "--expect-file-sha256" && /^[a-f0-9]{64}$/.test(rest[1]);
    if (!directory || (rest.length && !guardedLifecycle && !reviewedRollback && !guardedRestore) || ![...noArgument, ...withManifest, ...controls, "backup", "verify-backup", "restore"].includes(operation) || noArgument.includes(operation) === Boolean(input)) throw new Error(usage);
    const root = path.resolve(directory);
    if (operation === "list") return catalog.list(root);
    if (operation === "status") return catalog.status(root);
    if (operation === "doctor") return diagnostic(root);
    if (operation === "tasks") return queue.list(root);
    if (operation === "work-once") return runner.workOnce(root);
    if (operation === "worker") {
        const worker = watchQueue(root, { onOutcome: result => console.log(JSON.stringify(result)),
            onObservationError: () => console.error("Worker queue check could not be recorded. Validation will continue.") });
        const stop = () => worker.stop();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        console.log(JSON.stringify({ worker: "manifest-validation", status: "ready", parallelism: worker.stats().parallelism }));
        try {
            await worker.stopped;
            return { worker: "manifest-validation", status: "stopped", ...worker.stats() };
        } finally {
            process.removeListener("SIGINT", stop);
            process.removeListener("SIGTERM", stop);
        }
    }
    if (operation === "verify-backup") return backup.verifyBackup(path.resolve(input));
    if (operation === "backup") return backup.exportBackup(root, path.resolve(input));
    if (operation === "restore") return backup.restoreBackup(root, path.resolve(input), guardedRestore ? rest[1] : undefined);
    if (operation === "report") return report(root, input);
    if (operation === "trace") return trace(root, input);
    if (operation === "approve-review" || operation === "refuse-review") return { changed: queue.reviewTask(root, input, operation === "approve-review") };
    if (controls.includes(operation)) return { changed: queue.control(root, input, operation) };
    const manifest = await loadManifest(input);
    if (operation === "validate") return { valid: Boolean(validate("manifest", manifest)) };
    if (operation === "preview-rollback") return catalog.previewRollback(root, manifest);
    const meta = { actor: "local-operator", correlationId: randomUUID() };
    const lifecycle = guardedLifecycle ? { expectedLifecycle: rest[1] } : reviewedRollback ? { expectedReview: rest[1] } : undefined;
    if (operation === "remove") return { result: catalog.remove(root, manifest, meta, lifecycle) };
    if (operation === "check-service") return catalog.checkService(root, manifest, meta);
    if (operation === "grant-service" || operation === "revoke-service") return { result: catalog.serviceAccess(root, manifest, operation === "grant-service", meta) };
    if (operation === "enable" || operation === "disable") return { result: catalog.setEnabled(root, manifest, operation === "enable", meta, lifecycle) };
    return { result: catalog[operation](root, manifest, meta, lifecycle) };
}

main(process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result, null, 2));
}).catch(error => {
    console.error(`${error.code || "OS_CATALOG_ERROR"}: ${error.message}`);
    process.exitCode = 1;
});
