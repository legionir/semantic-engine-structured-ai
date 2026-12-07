"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "run-budget-extension-"));
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;

const settings = require("../../agent/config");
const createRunLifecycle = require("../../agent/host/run-lifecycle");
const createRunLimits = require("../../agent/host/run-limits");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
    const original = {
        max: settings.get("MAX_RUN_MS"),
        perStep: settings.get("MAX_RUN_MS_PER_STEP"),
        cap: settings.get("MAX_RUN_MS_CAP"),
        request: settings.get("MAX_REQUEST_MS"),
        stream: settings.get("MODEL_STREAM")
    };

    try {
        settings.set("MAX_RUN_MS", 600000);
        settings.set("MAX_RUN_MS_PER_STEP", 180000);
        settings.set("MAX_RUN_MS_CAP", 3600000);

        const startedAt = Date.now();
        const run = {
            started_at: startedAt,
            inHook: false,
            hook_deadline_at: null,
            plan_budget_ms: 0,
            budget_warning_sent: false
        };
        let summary = { exists: true, pending: 4, in_progress: 1 };

        const lifecycle = createRunLifecycle({
            AGENT_BUDGET: { spawned: 0 },
            AgentRunContext: class AgentRunContext {},
            runElapsedMs: () => Date.now() - startedAt,
            runManager: { current: () => run },
            runScheduler: {},
            currentPlanSummary: () => summary
        });

        const plannedDeadline = lifecycle.runDeadlineAt();
        assert.equal(plannedDeadline - startedAt, 900000);

        summary = { exists: true, pending: 1, in_progress: 0 };
        assert.equal(lifecycle.runDeadlineAt(), plannedDeadline, "the plan-derived budget must not shrink as steps complete");

        settings.set("MAX_RUN_MS", 1200000);
        assert.equal(lifecycle.runDeadlineAt() - startedAt, 1200000, "raising MAX_RUN_MS extends the active deadline");

        settings.set("MAX_RUN_MS", 1800);
        settings.set("MAX_RUN_MS_PER_STEP", 1000);
        settings.set("MAX_REQUEST_MS", 10000);
        settings.set("MODEL_STREAM", false);

        const runForSignal = {
            started_at: Date.now(),
            id: "run-budget-live-extension",
            controller: new AbortController(),
            cancelled_reason: null,
            budget_warning_sent: false
        };
        const host = {
            cancelRun(reason) {
                runForSignal.cancelled_reason = reason;
                runForSignal.controller.abort();
            },
            currentAgentBudget: () => ({ spawned: 0 }),
            currentRun: () => runForSignal,
            runDeadlineAt: () => runForSignal.started_at + settings.get("MAX_RUN_MS"),
            runElapsedMs: () => Date.now() - runForSignal.started_at
        };

        const limits = createRunLimits(host);
        const request = limits.createRequestSignal();
        await sleep(350);
        settings.set("MAX_RUN_MS", 4000);
        await sleep(1800);

        assert.equal(request.signal.aborted, false, "an in-flight request survives an increased run deadline");
        request.release();

        console.log("4/4 run budget extension checks passed");
    } finally {
        for (const [key, value] of Object.entries({
            MAX_RUN_MS: original.max,
            MAX_RUN_MS_PER_STEP: original.perStep,
            MAX_RUN_MS_CAP: original.cap,
            MAX_REQUEST_MS: original.request,
            MODEL_STREAM: original.stream
        })) {
            settings.set(key, value);
        }
        fs.rmSync(DATA_HOME, { recursive: true, force: true });
    }
})();
