"use strict";

/*
| Console behaviour — the plan, loops, approvals and the conversation bubbles
|
| Runs inside ui.test.js, in order, against the console it booted:
| a test here may rely on what an earlier group left on the page.
*/

const assert = require("assert");


module.exports = async function Conversation({ test, card, console_ }) {

    await test("the plan card renders phases, steps, agents and evidence live", () => {

        console_.send({
            type: "plan:autoroute:end",
            step: "P1.1",
            agent: "implementation",
            ok: true,
            plan: {
                exists: true,
                objective: "Ship the input system",
                steps: 2,
                done: 1,
                blocked: 0,
                routine: {
                    enabled: true,
                    before_task: ["safety_commit"],
                    after_task: ["verify", "review"]
                },
                phases: [
                    {
                        id: "P1",
                        title: "Core",
                        goal: "Implement and verify input",
                        status: "in_progress",
                        steps: [
                            {
                                id: "P1.1",
                                title: "Implement InputManager",
                                agent: "implementation",
                                status: "done",
                                evidence: "src/input.js changed; tests passed"
                            },
                            {
                                id: "P1.2",
                                title: "Run verification",
                                agent: "testing",
                                status: "pending",
                                evidence: null
                            }
                        ]
                    }
                ]
            }
        });

        const plan =
            document.getElementById("plan").textContent;

        assert.match(plan, /Ship the input system/);
        assert.match(plan, /P1 · Core/);
        assert.match(plan, /P1\.1/);
        assert.match(plan, /@implementation/);
        assert.match(plan, /tests passed/);
        assert.match(plan, /Runtime routine/);
        assert.equal(
            document.getElementById("planSummary").textContent,
            "1/2 done"
        );
    });

    await test("a loop is visible on the agent that is looping", () => {

        console_.send({
            type: "run:loop",
            agent: "main_agent",
            scope: "main_agent",
            repeats: 3,
            outcome: "notice",
            signature: "fs_read:Path does not exist: missing.md"
        });

        const tree =
            card.tree().textContent;

        assert.match(tree, /repeated failure ×3/);
        assert.match(tree, /missing\.md/);
    });

    await test("an answer the runtime could not read is shown on the agent", async () => {

        console_.send({
            type: "run:malformed",
            agent: "main_agent",
            scope: "main_agent",
            iteration: 4,
            code: "MALFORMED_TOOL_ARGUMENTS",
            reason: 'Native tool call "fs_write" has arguments that are not valid JSON.',
            attempt: 1,
            limit: 2,
            max_attempts: 3,
            outcome: "retry"
        });

        const tree =
            card.tree().textContent;

        assert.match(tree, /unreadable answer ×1/);
        assert.match(tree, /fs_write/);
        assert.match(
            card.log().textContent,
            /MALFORMED_TOOL_ARGUMENTS 1\/3/
        );

        console_.send({
            type: "run:malformed",
            agent: "main_agent",
            scope: "main_agent",
            iteration: 6,
            code: "TRUNCATED_RESPONSE",
            reason: "The endpoint truncated the model response.",
            attempt: 3,
            limit: 2,
            max_attempts: 3,
            outcome: "stopped"
        });

        const stopped = card.tree().textContent;
        assert.match(stopped, /unreadable answer ×3/);
        assert.match(stopped, /retry budget exhausted; run stopped/);
    });

    await test("approvals become one modal with a counter and approve all", async () => {

        for (const index of [1, 2, 3]) {

            console_.send({
                type: "approval:request",
                id: `approval_${index}`,
                agent: "main_agent",
                tool: "fs_write",
                reason: "writes to the workspace",
                groups: ["filesystem.write"],
                risk: index === 1 ? "medium" : "high",
                risk_reason: index === 1 ? "changes the workspace or reaches outside it" : "deletes files",
                arguments: { path: `file${index}.md` }
            });
        }

        assert.equal(
            document.getElementById("approvalsCount").textContent,
            "3"
        );

        const dialog =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0];

        assert.match(dialog.textContent, /Approval required — fs_write/);
        assert.match(dialog.textContent, /1\/3 pending/);
        assert.match(dialog.textContent, /Also waiting/);
        /* P2-03: the risk level is on the card, and on each request still waiting */
        const pill = dialog.querySelector(".approval-risk .risk-pill");
        assert.equal(pill.textContent, "medium");
        assert.ok(pill.classList.contains("risk-medium"));
        assert.match(dialog.querySelector(".approval-risk").textContent, /medium changes the workspace/);
        assert.equal(dialog.querySelectorAll(".queue .risk-pill.risk-high").length, 2);

        const footer = dialog.children[2];

        const labels =
            [...footer.children[0].children].map(
                button => button.textContent
            );

        assert.deepEqual(
            labels,
["Deny", "Approve", "Approve all (3)…"]
        );

        /* approving one advances the queue instead of closing it */
        footer.children[0].children[1].dispatch("click");

        assert.equal(
            document.getElementById("approvalsCount").textContent,
            "2"
        );

        assert.match(
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0].textContent,
            /1\/2 pending/
        );

        /* approve all empties the queue and closes the modal */
        const remaining =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0].children[2];

        remaining.children[0].children[2].dispatch("click");

        /* plan S7: approve all first lists every request in full */
        const review =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0];

        assert.match(review.textContent, /approving all 2 requests/);
        assert.match(review.textContent, /file2\.md/);
        assert.match(review.textContent, /file3\.md/);
        assert.deepEqual([...review.children[2].children[0].children].map(button => button.textContent), ["Back", "Approve these 2"]);
        assert.equal(console_.posted.filter(item => item.url.startsWith("/api/approvals/")).length, 1, "nothing sent before the review is confirmed");

        review.children[2].children[0].children[1].dispatch("click");

        assert.equal(
            document.getElementById("approvalsCount").textContent,
            "0"
        );

        assert.equal(
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            ).length,
            0
        );

        /* the three answers are actually sent to the runtime */
        await new Promise(resolve => setTimeout(resolve, 5));

        assert.equal(
            console_.posted.filter(
                item => item.url.startsWith("/api/approvals/")
            ).length,
            3
        );

        assert.ok(
            console_.posted
                .filter(item => item.url.startsWith("/api/approvals/"))
                .every(item => item.body.approved === true)
        );
    });

    await test("plan S7: a patch is a diff, a command a code block, a symlinked path shows where it lands", async () => {

        console_.send({
            type: "approval:request",
            id: "approval_patch",
            agent: "main_agent",
            tool: "apply_patch",
            reason: "edits files",
            groups: ["filesystem.write"],
            arguments: { paths: ["link/config"], patch: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old line\n+new line" },
            resolved_paths: { "link/config": ".git/config" }
        });

        const dialog = () => [...document.body.children].filter(child => child.classList.contains("modal-backdrop"))[0].children[0];
        const rows = [...dialog().querySelectorAll(".approval-diff .diff-line")];
        assert.equal(rows.length, 5, "one row per diff line");
        assert.ok(rows[3].classList.contains("del") && rows[3].textContent.includes("old line"));
        assert.ok(rows[4].classList.contains("add") && rows[4].textContent.includes("new line"));
        assert.match(dialog().querySelector(".approval-paths").textContent, /link\/config → really \.git\/config/);
        dialog().children[2].children[0].children[0].dispatch("click");

        console_.send({
            type: "approval:request",
            id: "approval_cmd",
            agent: "main_agent",
            tool: "terminal_exec",
            reason: "commands",
            groups: ["process.exec"],
            arguments: { command: "npm test\nrm -rf build" }
        });

        assert.equal(dialog().querySelector(".approval-command").textContent, "npm test\nrm -rf build");
        dialog().children[2].children[0].children[0].dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 5));
    });

    await test("the conversation is drawn as bubbles, reasoning folded away", () => {

        console_.send({
            type: "session:message",
            message: {
                role: "user",
                kind: "message",
                content: "audit the repository",
                at: Date.now()
            }
        });

        console_.send({
            type: "session:message",
            message: {
                role: "assistant",
                kind: "thinking",
                agent: "main_agent",
                iteration: 1,
                content: "first I will read the plan",
                at: Date.now()
            }
        });

        console_.send({
            type: "session:message",
            message: {
                role: "assistant",
                kind: "response",
                content: "the loader lives in src/boot.ts",
                at: Date.now()
            }
        });

        const chat =
            document.getElementById("chat");

        const bubbles =
            [...chat.querySelectorAll(".bubble")];

        assert.equal(bubbles.length, 3);

        assert.ok(bubbles[0].classList.contains("user"));
        assert.ok(bubbles[1].classList.contains("thinking"));
        assert.ok(bubbles[2].classList.contains("assistant"));

        assert.match(chat.textContent, /audit the repository/);
        assert.match(chat.textContent, /first I will read the plan/);
        assert.match(chat.textContent, /src\/boot\.ts/);

        /* reasoning sits behind a summary rather than in the flow */
        assert.equal(bubbles[1].children[0].tagName, "DETAILS");
    });

    await test("markdown is rendered and Persian bubbles use RTL direction", () => {

        console_.send({
            type: "session:message",
            message: {
                role: "user",
                kind: "message",
                content: "# سلام\n\n**این متن** را در `src/app.ts` ببین."
            }
        });

        console_.send({
            type: "session:message",
            message: {
                role: "assistant",
                kind: "response",
                content: "## گزارش\n\n- مورد اول\n- مورد دوم\n\n[مستندات](https://example.com)"
            }
        });

        const bubbles = [...document.getElementById("chat").querySelectorAll(".bubble")];
        const user = bubbles[bubbles.length - 2];
        const assistant = bubbles[bubbles.length - 1];

        assert.equal(user.dir, "rtl");
        assert.ok(user.classList.contains("rtl"));
        assert.equal(user.children[1].children[0].tagName, "H1");
        assert.equal(user.children[1].children[1].children[0].tagName, "STRONG");

        assert.equal(assistant.dir, "rtl");
        assert.ok(assistant.classList.contains("rtl"));
        assert.equal(assistant.children[1].children[0].tagName, "H2");
        assert.equal(assistant.children[1].children[1].tagName, "UL");
        assert.equal(assistant.children[1].children[2].children[0].tagName, "A");
        assert.match(assistant.textContent, /مستندات/);
    });

    await test("a user message's execution renders as a stage-by-stage block", () => {

        const turn = "turn-abc";

        console_.send({
            type: "session:message",
            message: {
                role: "user",
                kind: "message",
                content: "fix the physics",
                turn_id: turn,
                at: Date.now()
            }
        });

        /* the same turn's execution events arrive from the runtime */
        console_.send({
            type: "agent:iteration",
            agent: "main_agent",
            scope: "main_agent",
            iteration: 1,
            turn_id: turn
        });

        console_.send({
            type: "agent:action",
            agent: "main_agent",
            scope: "main_agent",
            action: "tool_call",
            turn_id: turn
        });

        console_.send({
            type: "tool:start",
            agent: "main_agent",
            id: "c1",
            name: "fs_edit",
            turn_id: turn
        });

        console_.send({
            type: "tool:end",
            agent: "main_agent",
            id: "c1",
            name: "fs_edit",
            success: true,
            turn_id: turn
        });

        const chat =
            document.getElementById("chat");

        /* an execution block appeared under the user message */
        const blocks =
            [...chat.querySelectorAll(".turn-execution")];

        assert.equal(blocks.length, 1);
        assert.match(blocks[0].textContent, /execution/);
        assert.match(blocks[0].textContent, /1 tool call/);
        assert.match(blocks[0].textContent, /fs_edit/);
        assert.match(blocks[0].textContent, /tool_call/);
    });

    await test("a git report is drawn as its own bubble with a branch", () => {

        console_.send({
            type: "session:message",
            message: {
                role: "system",
                kind: "git-report",
                content: "2 files changed, 1 new file, 0 files removed",
                branch: "arena/01a011ec-structured-ai",
                at: Date.now()
            }
        });

        const chat =
            document.getElementById("chat");

        const report =
            [...chat.querySelectorAll(".git-report")];

        assert.equal(report.length, 1);
        assert.match(report[0].textContent, /git/);
        assert.match(report[0].textContent, /arena/);
        assert.match(report[0].textContent, /2 files changed, 1 new file/);
    });

    await test("P5-03: a git report carries the turn's checks, folded under one line, with Comment", () => {

        console_.send({
            type: "session:message",
            message: {
                role: "system",
                kind: "git-report",
                content: "1 file changed",
                checks: "2 commands · tests: 0 passed, 1 failed",
                walkthrough: {
                    commands: [
                        { command: "npm run build", exit_code: 0, ok: true, test: false, background: false, duration_ms: 2100 },
                        { command: "npm test", exit_code: 1, ok: false, test: true, background: false, duration_ms: 5300 }
                    ],
                    tests: { passed: 0, failed: 1 },
                    images: [{ tool: "mcp__playwright__browser_take_screenshot", count: 2 }],
                    tools: 4
                },
                at: Date.now()
            }
        });

        const walk = [...document.getElementById("chat").querySelectorAll(".git-report")].at(-1).querySelector(".walkthrough");

        assert.ok(walk, "the checks are drawn under the report");
        assert.ok(walk.classList.contains("failed"), "a failed test run colours the line");
        assert.match(walk.querySelector("summary").textContent, /Checks 2 commands · tests: 0 passed, 1 failed/);
        assert.deepEqual([...walk.querySelectorAll(".walkthrough-command code")].map(node => node.textContent), ["npm run build", "npm test"]);
        assert.match(walk.querySelector(".walkthrough-command.bad .walkthrough-meta").textContent, /test · exit 1 · 5\.3s/);
        assert.match(walk.querySelector(".walkthrough-images").textContent, /2 images from mcp__playwright__browser_take_screenshot/);

        const box = document.getElementById("task");
        let focused = false;
        /* the real focus would leave a blur timer behind for later scenarios */
        box.focus = () => { focused = true; };
        box.value = "";
        walk.querySelector(".walkthrough-comment").dispatch("click");
        assert.equal(box.value, "About the walkthrough (failed: npm test): ");
        assert.ok(focused, "the message box is focused for the reply");
        delete box.focus;
        box.value = "";
        box.dispatch("input");
    });

    await test("a request in flight is visible while it is waiting", async () => {

        console_.send({
            type: "request:start",
            agent: "main_agent",
            role: "MAIN",
            model: "gpt-oss-20b"
        });

        const chat =
            document.getElementById("chat");

        /* from the request's start the card is on screen with its title,
           but nothing streamed yet: no seconds, no window text */
        const early = chat.querySelector(".pending");
        assert.ok(early, "the waiting bubble shows from the request's start");
        assert.match(early.querySelector(".who").textContent, /^Thinking · \d\d:\d\d:\d\d · gpt-oss-20b$/, "the model being asked, not the agent");
        assert.equal(early.querySelector(".pending-box .text").textContent, "", "no seconds before the stream");
        assert.equal(early.querySelector(".partial").textContent, "", "no window text before the stream");

        console_.send({
            type: "model:delta",
            agent: "main_agent",
            role: "MAIN",
            reasoning: "let me look at the task"
        });

        /* like a finished thinking bubble: the title above the box, with the time it began */
        assert.match(chat.querySelector(".pending > .who").textContent, /^Thinking · \d\d:\d\d:\d\d · gpt-oss-20b$/, "the model being asked, not the agent");
        assert.ok(chat.querySelector(".pending > .pending-box .text"), "the seconds are inside the box");
        assert.match(chat.querySelector(".pending > .pending-box .text").textContent, /^\d+\.\d s$/, "the counter starts with the stream");

        const pending =
            [...chat.querySelectorAll(".pending")];

        assert.equal(pending.length, 1);

        const reasoning = chat.querySelector("details");
        assert.ok(reasoning, "the previous reasoning card is missing");

        reasoning.open = true;
        chat.scrollTop = 37;
        chat.dispatch("scroll");

        /* plan T5: wait for the waiting timer to tick (it rewrites the
           elapsed time), not for a fixed time */
        const firstText = pending[0].textContent;
        await require("../../helpers/wait-for").waitFor(() => pending[0].textContent !== firstText, { label: "the waiting timer to tick" });

        assert.equal(
            chat.querySelector("details"),
            reasoning,
            "the waiting timer rebuilt the conversation"
        );
        assert.equal(reasoning.open, true);
        assert.equal(chat.scrollTop, 37);
        assert.equal([...chat.querySelectorAll(".pending")][0], pending[0]);

        const elapsed = /([\d.]+) s/.exec(pending[0].textContent);
        assert.ok(elapsed && Number(elapsed[1]) > 0);

        /* the streamed reasoning and the streamed answer are both shown
           while the request is still in flight */
        console_.send({ type: "model:delta", agent: "main_agent", role: "MAIN", reasoning: "checking the plan" });
        assert.match(chat.querySelector(".pending .partial.reasoning").textContent, /checking the plan/, "the reasoning half of the waiting bubble");

        console_.send({
            type: "model:delta",
            agent: "main_agent",
            role: "MAIN",
            text: "{\"version\":\"1.0\",\"action\":\"final\",\"tool_calls\":null,\"delegations\":null,\"response\":{\"type\":\"text\",\"content\":\"MOCK_OK\"},\"data\":null,\"error\":null,\"performed\":null}"
        });
        const streamed = chat.querySelector(".pending .partial");
        assert.ok(streamed, "the streamed answer is shown while it is still being written");
        assert.match(streamed.textContent, /MOCK_OK/, "the content field of the action, not the JSON");
        assert.match(chat.querySelector(".pending > .who").textContent, /· writing$/, "the title says it is writing");

        console_.send({
            type: "request:end",
            agent: "main_agent",
            role: "MAIN",
            outcome: "answered",
            duration_ms: 1830
        });

        assert.equal(
            [...document.getElementById("chat")
                .querySelectorAll(".pending")].length,
            0
        );
    });

    await test("the chat toggle button switches agent responses between rendered Markdown and raw text", () => {

        const mdPayload = "# Complex Summary\n\n| File | Status |\n| --- | --- |\n| `app.js` | **ok** |\n\n```js\nconst x = 1;\n```";

        console_.send({
            type: "session:message",
            message: { role: "user", kind: "message", content: "**User** prompt" }
        });
        console_.send({
            type: "session:message",
            message: { role: "assistant", kind: "message", content: mdPayload }
        });

        const chat = document.getElementById("chat");
        const toggle = document.getElementById("chatFormatToggle");
        assert.ok(toggle, "chat format toggle button exists");
        assert.ok(document.querySelector("#composerAdvanced #runOptions #chatFormatToggle"), "the Raw toggle lives in the composer Options, beside Effort and Cap $");
        assert.equal(document.querySelector(".composer-tools #chatFormatToggle"), null, "the Raw toggle is no longer in the tools row under the input");
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        assert.equal(toggle.textContent, "Raw · off");
        assert.ok(chat.querySelector("h1.md-heading"), "Markdown heading is rendered by default");
        assert.ok(chat.querySelector("table.md-table"), "Markdown table is rendered by default");
        assert.equal(chat.querySelectorAll(".raw-message-content").length, 0);

        toggle.dispatch("click");
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        assert.equal(toggle.textContent, "Raw · on");
        const rawBlocks = [...chat.querySelectorAll(".bubble.assistant .raw-message-content")];
        assert.ok(rawBlocks.length >= 1, "agent bubbles render raw content pre block");
        assert.ok(rawBlocks.some(node => node.textContent === mdPayload), "raw markdown source is preserved verbatim");
        assert.equal(chat.querySelectorAll(".bubble.assistant table.md-table").length, 0, "rendered markdown tables are replaced in raw mode");
        assert.ok(chat.querySelector(".bubble.user .message-content strong"), "user message remains rendered");

        toggle.dispatch("click");
        assert.equal(toggle.getAttribute("aria-pressed"), "false");
        assert.equal(toggle.textContent, "Raw · off");
        assert.ok(chat.querySelector("table.md-table"), "Markdown preview returns when toggled back");
    });

    await test("a sent message's time and Edit / Delete sit small under its bubble, not inside it", () => {

        console_.send({
            type: "session:message",
            message: { role: "user", kind: "message", content: "rewindable", turn_id: "turn-ui-sent", at: Date.now() }
        });

        const sent = [...document.getElementById("chat").querySelectorAll(".sent")]
            .find(node => node.textContent.includes("rewindable"));
        assert.ok(sent, "the operator's message is wrapped with its footer");
        const bubble = sent.querySelector(".bubble.user");
        const foot = sent.querySelector(".sent-foot");
        assert.ok(bubble && foot, "bubble and footer");
        assert.equal(bubble.querySelector(".stamp"), null, "no time inside the bubble");
        assert.equal(bubble.querySelector(".message-actions"), null, "no buttons inside the bubble");
        assert.ok(foot.querySelector(".stamp"), "the time is under the bubble");
        assert.deepEqual(
            [...foot.querySelectorAll(".message-actions button")].map(button => button.getAttribute("aria-label")),
            ["Edit message", "Delete message"]
        );
    });

    await test("P5-05: deleting a message whose turns changed files offers to restore them", async () => {

        const settle = () => new Promise(resolve => setTimeout(resolve, 20));
        const deleteOf = text => [...document.getElementById("chat").querySelectorAll(".sent")]
            .find(node => node.textContent.includes(text)).querySelector('button[aria-label="Delete message"]');
        const confirmModal = () => document.querySelector(".modal.confirm-modal");
        const press = label => [...confirmModal().querySelectorAll(".modal-foot button")].find(button => button.textContent === label).dispatch("click");

        /* a message is rewound only between tasks */
        const { state } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "..", "..", "web", "public", "app", "store.js")).href);
        const status = state.status;
        state.status = "done";

        /* no files changed: the sentence says they stay, no box */
        deleteOf("rewindable").dispatch("click");
        await settle();
        assert.equal(confirmModal().querySelector(".message-restore-files"), null);
        assert.match(confirmModal().textContent, /Files already changed stay as they are/);
        press("Cancel");
        await settle();

        console_.send({ type: "run:snapshot", phase: "after", run_id: "run-ui-sent", turn_id: "turn-ui-sent", files: 2, added: 3, removed: 1 });
        console_.reply("POST /api/rewind", { rewound: true, started: false });
        deleteOf("rewindable").dispatch("click");
        await settle();

        const option = confirmModal().querySelector(".message-restore-files");
        assert.ok(option, "the restore box is offered");
        assert.match(option.textContent, /Also restore the files these turns changed \(2\)/);
        option.querySelector("input").checked = true;
        press("Delete");
        await settle();

        const sent = console_.posted.filter(item => item.url === "/api/rewind").at(-1);
        assert.deepStrictEqual(sent.body, { turn_id: "turn-ui-sent", restore_files: true });
        state.status = status;
    });

    await test("P5-07: a scheduled job that failed in another conversation is told here; its own conversation shows it already", async () => {

        const chat = document.getElementById("chat");
        const errors = () => [...chat.querySelectorAll(".bubble")].filter(node => /Scheduled job/.test(node.textContent));

        console_.send({ type: "schedule:run", schedule_id: "sch_1", name: "Nightly tests", project_id: "prj-other", trigger: "schedule", status: "started" });
        assert.equal(errors().length, 0, "a start says nothing");
        console_.send({ type: "schedule:run", schedule_id: "sch_1", name: "Nightly tests", project_id: "prj-other", trigger: "schedule", status: "failed", detail: "model error" });
        assert.equal(errors().length, 1);
        assert.match(errors()[0].textContent, /Scheduled job "Nightly tests" failed: model error/);
    });

    await test("item 18: the main agent's context use and a degraded endpoint show small under the composer", async () => {

        const note = document.getElementById("runNote");

        console_.send({ type: "run:cost", agent: "reviewer", role: "L1", prompt_tokens: 900, context_window_tokens: 1000 });
        assert.equal(note.querySelector(".run-context"), null, "a sub-agent's request is not the conversation's context");

        console_.send({ type: "run:cost", agent: "main_agent", role: "MAIN", prompt_tokens: 42000, context_window_tokens: 100000 });
        assert.equal(note.querySelector(".run-context").textContent, "context 42%");
        assert.ok(!note.querySelector(".run-context").classList.contains("full"));

        console_.send({ type: "run:cost", agent: "main_agent", role: "MAIN", prompt_tokens: 85000, context_window_tokens: 100000 });
        assert.ok(note.querySelector(".run-context").classList.contains("full"), "80% and over is marked");

        console_.send({ type: "run:cost", agent: "main_agent", role: "MAIN", prompt_tokens: 85000, context_window_tokens: null });
        assert.equal(note.querySelector(".run-context").textContent, "context 85%", "an unknown window keeps the last known value");

        console_.send({ type: "endpoint:degraded", role: "MAIN", model: "local-model", reason: "response_format is not supported", dropped: "response_format" });
        const degraded = note.querySelector(".run-degraded");
        assert.equal(degraded.textContent, "local-model: response schema off");
        assert.equal(degraded.getAttribute("title"), "response_format is not supported");

        /* later groups start from an empty note */
        const { state, touch } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "..", "..", "web", "public", "app", "store.js")).href);
        state.contextUsage = null;
        state.endpointDegraded = null;
        touch("quality");
        assert.equal(note.textContent.trim(), "");
    });

    await test("a bubble is right-to-left only when most of its letters are, and the message box follows what is typed", async () => {

        const chat = document.getElementById("chat");
        const say = content => {
            console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content, at: Date.now() } });
            return [...chat.querySelectorAll(".bubble")].at(-1);
        };

        const mixed = say("Fix the login bug in the قسمت settings page");
        assert.equal(mixed.dir, "ltr", `one Persian word in English stays LTR (actual: ${mixed.dir}; text: ${mixed.textContent})`);
        assert.equal(say("لطفا فایل README.md را بخوان و خلاصه کن").dir, "rtl", "a file name in Persian stays RTL");
        assert.equal(say("```js\nconst answer = computeTheValue(input, options);\n```\nاین کد را توضیح بده").dir, "rtl", "code does not vote");

        const { directionOf } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "..", "..", "web", "public", "app", "direction.js")).href);
        assert.equal(directionOf("۱۲۳۴ test"), "ltr", "digits are not letters");
        assert.equal(directionOf(""), "ltr");

        const box = document.getElementById("task");
        box.value = "سلام، این پروژه را بررسی کن";
        box.dispatch("input");
        assert.equal(box.getAttribute("dir"), "rtl", "Persian typed in the box turns it RTL");
        box.value = "check the build";
        box.dispatch("input");
        assert.equal(box.getAttribute("dir"), "ltr");
        box.value = "";
        box.dispatch("input");
    });

    await test("an agent's bubble names the model that wrote it; only the newest reasoning is open", async () => {

        const chat = document.getElementById("chat");
        const send = message => console_.send({ type: "session:message", message: { at: Date.now(), ...message } });

        send({ role: "user", kind: "message", content: "label me", turn_id: "turn-model" });
        send({ role: "assistant", kind: "thinking", agent: "main_agent", iteration: 1, turn_id: "turn-model", model: "gpt-5-mini", content: "step one" });
        send({ role: "assistant", kind: "model", agent: "main_agent", iteration: 1, turn_id: "turn-model", model: "gpt-5-mini", content: "{}" });
        let thinking = [...chat.querySelectorAll(".bubble.thinking details")];
        assert.equal(thinking.at(-1).open, true, "the newest reasoning is open");
        assert.match(thinking.at(-1).querySelector("summary").textContent, /^Thinking · \d\d:\d\d:\d\d · gpt-5-mini · main_agent · iteration 1$/, "the title carries the time and the agent");

        send({ role: "assistant", kind: "thinking", agent: "reviewer", iteration: 2, turn_id: "turn-model", model: "claude-x", content: "step two" });
        thinking = [...chat.querySelectorAll(".bubble.thinking details")];
        assert.equal(thinking.at(-2).open, false, "the earlier one folds when a new one arrives");
        assert.equal(thinking.at(-1).open, true);
        assert.match(thinking.at(-1).querySelector("summary").textContent, /claude-x · reviewer/, "a sub-agent's name follows its model");

        thinking.at(-2).open = true;
        send({ role: "assistant", kind: "response", turn_id: "turn-model", content: "all done" });
        assert.equal(thinking.at(-2).open, true, "one the operator opened again stays open");

        const answer = [...chat.querySelectorAll(".answer .bubble")].at(-1);
        assert.equal(answer.querySelector(".who").textContent, "gpt-5-mini", "the answer names the model that ran the turn");

        send({ role: "assistant", kind: "response", content: "no model known" });
        const unknown = [...chat.querySelectorAll(".bubble")].at(-1).querySelector(".who").textContent;
        assert.equal(unknown, "agent", `unknown model: agent (actual: ${unknown})`);
    });

    await test("bubbles credit the layer, agent and role that wrote them; a delegation names its work", async () => {

        const chat = document.getElementById("chat");
        const send = message => console_.send({ type: "session:message", message: { at: Date.now(), ...message } });
        const turn = "turn-attrib";

        send({ role: "user", kind: "message", content: "who wrote this", turn_id: turn });
        send({
            role: "assistant",
            kind: "response",
            agent: "reviewer",
            depth: 1,
            persona: "auditor",
            turn_id: turn,
            model: "claude-x",
            content: "checked",
            usage: {
                prompt_tokens: 1200,
                completion_tokens: 40,
                estimated: false,
                sections: { system: 300, tools: 200, history: 500, user: 200 }
            }
        });

        const answer = [...chat.querySelectorAll(".answer .bubble")].at(-1);
        assert.match(
            answer.querySelector(".who").textContent,
            /^claude-x · reviewer · auditor · layer 1( · |$)/,
            "model, agent, role and layer in one line"
        );
        assert.match(
            answer.querySelector(".who").getAttribute("title") || "",
            /system 300 · tools 200 · history 500 · user 200/,
            "the hover breaks the input down by section"
        );

        /* the execution banner of the same turn says what a delegation handed over */
        console_.send({ type: "agent:iteration", agent: "main_agent", scope: "main_agent", iteration: 5, turn_id: turn });
        console_.send({
            type: "agent:action",
            agent: "main_agent",
            scope: "main_agent",
            iteration: 5,
            action: "delegate",
            delegate: { agent: "implementation", task: "write the parser" },
            turn_id: turn
        });
        console_.send({ type: "tool:start", agent: "main_agent", id: "c1", name: "fs_read", turn_id: turn });
        console_.send({ type: "tool:end", agent: "main_agent", id: "c1", name: "fs_read", success: true, turn_id: turn });

        const phases = chat.querySelector(`.turn-execution[data-turn-id="${turn}"] .turn-execution-phases`);
        assert.ok(phases, "the execution banner renders");
        assert.match(
            phases.textContent,
            /action: delegate → implementation: write the parser/,
            "the delegation line names the agent and the task"
        );
    });

    await test("an execution block is open while a call runs and folds when every call has finished", async () => {

        const chat = document.getElementById("chat");
        const turn = "turn-fold";
        const block = () => chat.querySelector(`.turn-execution[data-turn-id="${turn}"]`);

        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "fold", turn_id: turn, at: Date.now() } });
        console_.send({ type: "tool:start", id: "f1", name: "shell", agent: "main_agent", turn_id: turn, arguments_preview: "{\"command\": \"npm test\"}" });
        assert.equal(block().open, true, "a running call opens its block");
        console_.send({ type: "tool:start", id: "f2", name: "fs_read", agent: "main_agent", turn_id: turn });
        console_.send({ type: "tool:end", id: "f1", name: "shell", agent: "main_agent", turn_id: turn, success: true });
        assert.equal(block().open, true, "still open while one call runs");
        console_.send({ type: "tool:end", id: "f2", name: "fs_read", agent: "main_agent", turn_id: turn, success: true });
        assert.equal(block().open, false, "every call finished: folded");

        /* the operator's own choice outlives the automatic one */
        const element = block();
        element.open = true;
        element.dispatchEvent(new window.Event("toggle"));
        console_.send({ type: "tool:start", id: "f3", name: "shell", agent: "main_agent", turn_id: turn });
        console_.send({ type: "tool:end", id: "f3", name: "shell", agent: "main_agent", turn_id: turn, success: true });
        assert.equal(block().open, true, "a block the operator opened stays open");
    });

    await test("the header keeps the agent's state and the link to the server apart", async () => {

        const pill = document.getElementById("statusText");
        const chip = document.getElementById("gatewayHealth");

        console_.send({ type: "run:status", status: "failed" });
        assert.equal(pill.textContent, "task failed", "a failed task reads as the task, not the connection");
        assert.match(pill.title, /^Agent: /);
        assert.equal(chip.classList.contains("link-down"), false);

        console_.streams.at(-1).onerror();
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(pill.textContent, "task failed", "the agent pill never says reconnecting");
        assert.ok(pill.classList.contains("stale"), "it is the last known state");
        assert.equal(chip.textContent, "reconnecting", "the connection is the health chip's");
        assert.ok(chip.classList.contains("link-down"));

        console_.send({ type: "run:status", status: "idle" });
        assert.equal(chip.classList.contains("link-down"), false, "an event arrived: connected again");
        assert.notEqual(chip.textContent, "reconnecting");
        assert.equal(pill.textContent, "idle");
        assert.equal(pill.classList.contains("stale"), false);
    });
};
