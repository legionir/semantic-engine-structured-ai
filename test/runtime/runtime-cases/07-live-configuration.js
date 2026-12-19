"use strict";

/*
| runtime.test.js: live configuration, context digest
|
| Runs inside runtime.test.js, in order, with what the runner set up
| (passed in `ctx`); a test here may rely on what an earlier group did.
*/

const assert = require("assert");


module.exports = async function liveConfigurationCases(ctx) {

    const {
        buildConversation,
        runtime,
        settings,
        test
    } = ctx;

    /* ---------------------------------------------------------------- */
    console.log("\nlive configuration");

    /* plan T1: both edits happen on a copy of agent/, in its own process;
       the checkout's files are never written */

    await test("editing a registry file takes effect without a restart", async () => {

        const { agentCopy } = require("../../helpers/agent-copy");
        const copy = agentCopy();

        try {

            const answer = copy.run(`
                const fs = require("fs");
                const runtime = require(AGENT);
                const file = ${JSON.stringify("agent/registry/policy.json")};
                const decide = () => runtime.policyEngine.evaluate("fs_read", { path: "x" }, "a").decision;
                const before = decide();
                const edited = JSON.parse(fs.readFileSync(file, "utf8"));
                edited.rules.push({ id: "probe", tools: ["fs_read"], action: "deny", reason: "probe" });
                fs.writeFileSync(file, JSON.stringify(edited, null, 2));
                runtime.loadRegistries(false);
                console.log(JSON.stringify({ before, after: decide() }));
            `);

            assert.deepEqual(answer, { before: "allow", after: "deny" }, "the policy engine kept the old rules");

        } finally {
            copy.remove();
        }

        assert.equal(
            runtime.policyEngine.evaluate(
                "fs_read", { path: "x" }, "a"
            ).decision,
            "allow"
        );
    });

    await test("editing a prompt file takes effect without a restart", async () => {

        const { agentCopy } = require("../../helpers/agent-copy");
        const copy = agentCopy();

        try {

            const answer = copy.run(`
                const fs = require("fs");
                const runtime = require(AGENT);
                const file = ${JSON.stringify("agent/config/execution_rules.txt")};
                const before = /PROBE MARKER/.test(runtime.executionRules());
                fs.writeFileSync(file, fs.readFileSync(file, "utf8") + "\\nPROBE MARKER\\n");
                console.log(JSON.stringify({ before, after: /PROBE MARKER/.test(runtime.executionRules()) }));
            `);

            assert.deepEqual(answer, { before: false, after: true });

        } finally {
            copy.remove();
        }

        assert.equal(
            /PROBE MARKER/.test(runtime.executionRules()),
            false
        );
    });

    await test("runtime tuning stays in the store; only named hard limits are fixed", async () => {

        const fs = require("fs");
        const path = require("path");

        const files = [];

        const walk = directory => {

            for (
                const entry
                of fs.readdirSync(directory, { withFileTypes: true })
            ) {

                const full = path.join(directory, entry.name);

                if (entry.isDirectory()) {

                    if (!["node_modules", ".git"].includes(entry.name)) {
                        walk(full);
                    }

                } else if (entry.name.endsWith(".js")) {

                    files.push(full);
                }
            }
        };

        for (const root of ["agent", "bin", "web"]) {
            walk(path.join(__dirname, "..", "..", "..", root));
        }

        // Fixed resource ceilings are not operator defaults. Keep any exception
        // tied to the exact file and constant so new tuning still fails here.
        const fixedLimits = new Map([
            ["agent/mcp/McpInteractions.js", ["MAX_PENDING_PER_SERVER_PROJECT", "MAX_STARTS_PER_MINUTE"]],
            ["agent/mcp/transports/HttpTransport.js", ["MAX_POST_RESPONSE_BYTES"]],
            ["agent/providers/HttpTransport.js", ["DEFAULT_RESPONSE_BYTES"]],
            ["agent/providers/StreamReaders.js", ["MAX_STREAM_BYTES", "MAX_LINE_CHARS"]],
            // Preview minimum backoffs and maximum bounds prevent tight polling,
            // oversized private snapshots and unbounded retry/lease histories.
            // Private creator assertion/review protocol and store ceilings.
            ["agent/os/CreatorDraftStore.js", ["MAX_DRAFTS", "MAX_BYTES"]],
            // Private fixture envelope, checkpoint size and assertion lifetime.
            // These bound trust evidence, not user-adjustable run tuning.
            ["agent/os/CreatorAssignmentSnapshot.js", ["MAX_BYTES", "CHECKPOINT_MAX_BYTES", "MAX_FIXTURE_LIFETIME"]],
            ["agent/os/CreatorIdentity.js", ["MAX_TTL"]],
            ["agent/os/CreatorReviews.js", ["TTL_MS", "MAX_PENDING", "PER_OWNER"]],
            ["agent/os/MemorySummary.js", ["SIZE_LIMIT"]],
            ["agent/os/Notes.js", ["MAX_TEXT_BYTES"]],
            ["agent/os/OwnerDesktop.js", ["MAX_BYTES"]],
            ["agent/os/PlatformStore.js", ["MAX_BYTES"]],
            // Bounded private linked admission, not a deployment schedule.
            ["agent/os/ProjectValidationAdmission.js", ["MAX_LINKED_DELAY_MS"]],
            // Fixed format/read envelopes, not project runtime tuning.
            // Finite input envelopes for unmounted review/reference paths, not deployment tunings.
            ["agent/os/InstallationRestorePlan.js", ["MAX_PROJECTS", "MAX_ARCHIVE_BYTES"]],
            // Existing legacy mirror coalescing window, not a tunable or a maintenance deadline.
            ["agent/projects/WorkspaceProfileMirror.js", ["MIRROR_DELAY_MS"]],
            ["agent/os/TaskSessionRef.js", ["MAX_SESSION_BYTES"]],
            ["agent/os/ProjectSettingsBackup.js", ["MAX_PROFILE", "MAX_PAYLOAD"]],
            ["agent/os/WidgetMigrationPlan.js", ["MAX_ENTRIES", "WIDGET_LIMIT"]],
            ["agent/os/WidgetReviewedCopy.js", ["MAX_SELECTED", "MAX_BYTES"]],
            // The fixed validation child has a maximum lifetime and a
            // heartbeat shorter than its fenced lease. Queue background
            // checks have a floor and ceilings when notifications are lost.
            ["agent/os/ManifestWorkerAdapter.js", ["DEADLINE_MS", "HEARTBEAT_MS"]],
            ["agent/os/QueueWake.js", ["MIN_TICK_MS", "NORMAL_CHECK_MS", "IDLE_CHECK_MS"]],
            // A bounded local audit envelope, not a retry or runtime setting.
            ["agent/os/TaskControlAudit.js", ["MAX_CONTROL_RECORDS"]],
            ["agent/os/TaskHistory.js", ["EVIDENCE_VERSION"]],
            // Private delivery fanout is fixed; there is no listener setting.
            ["agent/os/ValidationEventDelivery.js", ["MAX_LOCAL_LISTENERS"]],
            ["agent/os/TaskStore.js", ["SCHEMA_VERSION", "MAX_BYTES", "MAX_TASKS", "MAX_PREVIEW_LEASE_MS", "MIN_RETRY_BACKOFF_MS", "MAX_RETRY_BACKOFF_MS"]],
            ["agent/os/WorkerDaemon.js", ["MIN_LOCK_RETRY_MS"]],
            // The last-check format and sampling semantics are independent
            // of the per-daemon deployment parallelism setting.
            ["agent/os/WorkerObservation.js", ["INTERVAL_MS", "FRESH_MS", "MAX_BYTES"]],
            ["bin/agent-os-catalog.js", ["LIMIT"]],
            ["agent/schedule/ScheduleStore.js", ["DELIVERY_TTL_MS", "MAX_RECENT_DELIVERIES"]],
            ["agent/tools/filesystem/BoundedRead.js", ["MAX_READ_BYTES"]],
            ["agent/tools/process/TestReport.js", ["MAX_LINE_LENGTH"]],
            ["agent/tools/search/SearchTools.js", ["MAX_ACTIVE_SEARCHES"]],
            ["web/public/desktop/image.js", ["MAX_PIXELS"]],
            ["web/public/desktop/file-download.js", ["DOWNLOAD_LIMIT"]],
            ["web/public/desktop/sdk.js", ["SDK_VERSION", "MAX_NOTE_BYTES"]],
            ["web/server/console/archive-extract.js", ["MAX_ARCHIVE_METADATA_BYTES", "MAX_TAR_RECORD_BYTES"]],
            // Fixed request ceilings for the bounded file search and reviewed copy.
            ["web/server/console/file-name-search.js", ["NAME_LIMIT", "MATCH_LIMIT"]],
            ["web/server/console/reviewed-file-copy.js", ["COPY_LIMIT"]],
            ["web/server/console/project-jobs.js", ["MAX_TRACKED", "MAX_PENDING_ADMISSIONS"]]
        ]);
        const problems = [];

        for (const file of files) {

            const source = fs.readFileSync(file, "utf8");
            const name = path.relative(path.join(__dirname, "..", "..", ".."), file).split(path.sep).join("/");

            /* a setting captured once at module load goes stale */
            for (
                const match
                of source.matchAll(
                    /^const\s+([A-Z_][A-Z0-9_]*)\s*=\s*\n?\s*settings\.get/gm
                )
            ) {
                problems.push(`${name}: ${match[1]} is captured at load`);
            }

            /* a bare numeric constant at module level is configuration in hiding */
            for (
                const match
                of source.matchAll(/^const\s+([A-Z][A-Z0-9_]*)\s*=\s*[0-9][0-9_ */]*;/gm)
            ) {

                if (file.endsWith("storage.js") || fixedLimits.get(name)?.includes(match[1])) {
                    continue;
                }

                problems.push(`${name}: ${match[1]} is a hard coded constant`);
            }
        }

        assert.deepEqual(problems, []);
    });

    /* ---------------------------------------------------------------- */
    console.log("\ncontext digest");

    await test("old exchanges are replaced by one summary", async () => {

        const { digestOldest } =
            require("../../../agent/context");

        const messages =
            buildConversation(12, 3000);

        const seen = {};

        const report =
            await digestOldest(messages, {
                keepRecentExchanges: 3,

                summarise: async transcript => {

                    seen.transcript = transcript;

                    return "Read twelve files; the loader lives in src/boot.ts.";
                }
            });

        assert.equal(report.failed, false);
        assert.equal(report.digested_exchanges, 9);
        assert.ok(report.after < report.before / 2);

        /* the summariser saw the real material */
        assert.match(seen.transcript, /called: fs_read/);

        const digest =
            messages.find(
                message =>
                    typeof message.content === "string" &&
                    message.content.includes("context_digest")
            );

        assert.ok(digest);
        assert.match(
            JSON.parse(digest.content).digest,
            /src\/boot\.ts/
        );

        /* the three newest exchanges are untouched */
        const remaining =
            messages.filter(
                message => message.role === "tool"
            );

        assert.equal(remaining.length, 3);
    });

    await test("a failing summariser falls back instead of breaking the run", async () => {

        const { digestOldest } =
            require("../../../agent/context");

        const messages =
            buildConversation(8, 3000);

        const before = messages.length;

        const report =
            await digestOldest(messages, {
                summarise: async () => {

                    throw new Error("endpoint down");
                }
            });

        assert.equal(report.failed, true);
        assert.match(report.reason, /endpoint down/);

        /* nothing was lost */
        assert.equal(messages.length, before);
    });

    await test("state from one run does not leak into the next", async () => {

        const tools = require("../../../agent/tools");

        await tools.executeTool(
            "search_start",
            { path: ".", query: "zzz", wait_ms: 200 },
            { agent: "probe" }
        );

        const statsBefore =
            await tools.executeTool("runtime_stats", {}, { agent: "probe" });

        assert.ok(statsBefore.total_calls > 0);

        runtime.startRun();

        const sessions =
            await tools.executeTool("search_list", {}, { agent: "probe" });

        assert.equal(
            sessions.count,
            0,
            "a search session survived into the next run"
        );

        const statsAfter =
            await tools.executeTool("runtime_stats", {}, { agent: "probe" });

        assert.ok(
            statsAfter.total_calls <= 2,
            `telemetry carried ${statsAfter.total_calls} calls into the new run`
        );
    });

    await test("the summariser uses its own model, ceiling and timeout", async () => {

        const http = require("http");

        const seen = [];

        const server =
            http.createServer((req, res) => {

                let body = "";

                req.on("data", chunk => {
                    body += chunk;
                });

                req.on("end", () => {

                    seen.push(JSON.parse(body));

                    res.setHeader(
                        "content-type",
                        "application/json"
                    );

                    res.end(
                        JSON.stringify({
                            choices: [
                                {
                                    message: {
                                        role: "assistant",
                                        content: "a digest"
                                    }
                                }
                            ]
                        })
                    );
                });
            });

        await new Promise(
            resolve => server.listen(0, "127.0.0.1", resolve)
        );

        const previousUrl =
            process.env.AGENT_BASE_URL;

        settings.set(
            "AGENT_BASE_URL",
            `http://127.0.0.1:${server.address().port}/v1`
        );

        /* the summary layer's first value is the base level; the cheaper
           model below outranks it (a console-set override would now
           win, by design) */
        settings.set("ENDPOINT_SUMMARY_MODEL", "main-model");

        try {

            /* by default the summary layer's model does the work */

            await runtime.summariseTranscript("some history");

            assert.equal(seen[0].model, "main-model");
            assert.equal(seen[0].temperature, 0);
            assert.equal(seen[0].max_tokens, 700);
            assert.equal(seen[0].tools, undefined);
            assert.equal(seen[0].response_format, undefined);

            /* and a cheaper one can be pointed at it */

            settings.set("ENDPOINT_SUMMARY_MODEL", "small-model");
            settings.set("CONTEXT_SUMMARY_MAX_TOKENS", 300);

            await runtime.summariseTranscript("some history");

            assert.equal(seen[1].model, "small-model");
            assert.equal(seen[1].max_tokens, 300);

            /* a memory fold passes its own, larger cap and asks for the
               finish reason so a truncated reply can be told apart */
            const detailed = await runtime.summariseTranscript(
                "some history",
                "return json",
                { maxTokens: 2000, detailed: true }
            );

            assert.equal(seen[2].max_tokens, 2000);
            assert.deepEqual(detailed, { text: "a digest", finish_reason: null });

            /* the agent's own requests are unaffected: no agent-level
               model exists, only layers and the session pick */
            assert.equal(runtime.activeModel({}), "");

        } finally {

            settings.reset("ENDPOINT_SUMMARY_MODEL");
            settings.reset("CONTEXT_SUMMARY_MAX_TOKENS");

            if (previousUrl === undefined) {
                settings.reset("AGENT_BASE_URL");
            } else {
                settings.set("AGENT_BASE_URL", previousUrl);
            }

            await new Promise(resolve => server.close(resolve));
        }
    });
};
