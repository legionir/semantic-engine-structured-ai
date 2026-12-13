"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "remediation-invariants-"));
process.env.WORKSPACE_ROOT = scratch;
process.env.STRUCTURED_AI_DATA_HOME = path.join(scratch, "data");
const { planModeRefusal } = require("../../agent/policy/PlanModeGate");
const chat = require("../../agent/dashboard/DirectChat");
const { readBoundedText } = require("../../agent/context/BoundedTextFile");
const { readFileBounded, MAX_READ_BYTES } = require("../../agent/tools/filesystem/BoundedRead");
const jobsFor = require("../../web/server/console/project-jobs");

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("plan mode grants only recognized inspection and planning capabilities", () => {
    for (const name of ["git_init", "schedule_create", "dashboard_widget_save", "process_resize", "new_tool", "terminal_exec", "mcp_call"]) {
        assert.match(planModeRefusal(name), /plan mode/);
    }
    assert.equal(planModeRefusal("git_status"), null);
    assert.equal(planModeRefusal("git_worktree", { action: "list" }), null);
    assert.match(planModeRefusal("git_worktree", { action: "add" }), /plan mode/);
    assert.equal(planModeRefusal("plan_set"), null);
});

test("only one simultaneous direct-chat turn owns a conversation", async () => {
    const dataHome = path.join(scratch, "chat-data");
    const { id } = await chat.create({ dataHome });
    let answer;
    const gate = new Promise(resolve => { answer = resolve; });
    const deps = { dataHome, callAI: () => gate };
    const first = chat.send(id, { content: "first" }, deps);
    try {
        await assert.rejects(chat.send(id, { content: "second" }, deps), { status: 409 });
    } finally {
        answer({ choices: [{ message: { content: "reply" } }] });
    }
    const completed = await first;
    assert.deepEqual(completed.messages.map(message => message.content), ["first", "reply"]);
});

test("bounded text readers limit input while preserving small regular files", async () => {
    const file = path.join(scratch, "text.txt");
    fs.writeFileSync(file, "alpha");
    const root = fs.realpathSync(scratch);
    assert.deepEqual(readBoundedText(root, path.join(root, "text.txt"), 3), { text: "alp", truncated: true });
    assert.equal((await readFileBounded(file)).buffer.toString(), "alpha");
    fs.truncateSync(file, MAX_READ_BYTES + 1);
    await assert.rejects(readFileBounded(file), /read limit/);
});

test("job status stays scoped and terminal across successive run IDs", () => {
    const jobs = jobsFor({});
    const id = jobs.create("a", "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "queued", run_id: null });
    assert.equal(jobs.get("b", id), null);
    jobs.update(id, "running", "first");
    jobs.update(id, "queued");
    jobs.update(id, "running", "second");
    jobs.update(id, "done");
    jobs.update(id, "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "done", run_id: "second" });
});
