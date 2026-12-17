"use strict";

/* Plan S5: the default project's state lives in the data home, not in
   <workspace>/.agent; old state is carried over; require() writes nothing. */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

const temp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function listAll(dir) {
    const found = [];
    const walk = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            found.push(path.relative(dir, full));
            if (entry.isDirectory()) walk(full);
        }
    };
    walk(dir);
    return found.sort();
}

function node(script, env) {
    return spawnSync(process.execPath, ["-e", script], {
        env: { ...process.env, AGENT_VERBOSE: "0", ...env },
        cwd: env.WORKSPACE_ROOT,
        encoding: "utf8",
        timeout: 60000
    });
}


async function main() {

    await test("require('agent/agent.js') creates no file in the workspace or the data home", () => {
        const workspace = temp("s5-require-ws-");
        const data = temp("s5-require-data-");
        const run = node(`require(${JSON.stringify(path.join(REPO, "agent", "agent.js"))})`, { WORKSPACE_ROOT: workspace, STRUCTURED_AI_DATA_HOME: data });
        assert.equal(run.status, 0, run.stderr);
        assert.deepEqual(listAll(workspace), []);
        assert.deepEqual(listAll(data), []);
    });

    await test("with a data home, the default project's sessions, plan and events stay out of the workspace", () => {
        const workspace = temp("s5-default-ws-");
        const data = temp("s5-default-data-");
        const script = `
            const assert = require("assert");
            const agents = ${JSON.stringify(path.join(REPO, "agent"))};
            const sessions = require(agents + "/persistence/SessionRepository");
            const plans = require(agents + "/tools/planning/PlanRepository");
            const events = require(agents + "/persistence/EventStoreRepository");
            const session = sessions.emptySession("s-fixture");
            sessions.saveSession(session);
            const plan = plans.loadPlan();
            plans.savePlan({ ...plan, objective: "fixture objective" });
            events.appendQueued({ type: "run:start", run_id: "r1", at: Date.UTC(2026, 0, 1) }).then(ok => {
                assert.equal(ok, true);
                console.log(require(agents + "/persistence/DataRoot").currentRoot());
            }).catch(error => { console.error(error); process.exitCode = 1; });`;
        const run = node(script, { WORKSPACE_ROOT: workspace, STRUCTURED_AI_DATA_HOME: data, EVENTSTORE_ENABLED: "true", SESSIONS_ENABLED: "true" });
        assert.equal(run.status, 0, run.stderr);
        const root = run.stdout.trim().split("\n").pop();
        assert.equal(path.dirname(root), path.join(data, "workspaces"));
        const read = (...parts) => JSON.parse(fs.readFileSync(path.join(root, ...parts), "utf8").trim());
        assert.equal(read("sessions", "s-fixture.json").id, "s-fixture");
        assert.equal(read("plan.json").objective, "fixture objective");
        assert.equal(read("eventstore", "2026-01-01.jsonl").run_id, "r1");
        assert.ok(!fs.existsSync(path.join(workspace, ".agent")), `the workspace got: ${listAll(workspace).join(", ")}`);
    });

    await test("state an older version left in <workspace>/.agent is read after the upgrade", () => {
        const workspace = temp("s5-migrate-ws-");
        const data = temp("s5-migrate-data-");
        fs.mkdirSync(path.join(workspace, ".agent", "sessions"), { recursive: true });
        fs.writeFileSync(path.join(workspace, ".agent", "sessions", "old.json"), JSON.stringify({ id: "old" }));
        fs.writeFileSync(path.join(workspace, ".agent", "plan.json"), JSON.stringify({ items: [{ id: "x", title: "kept", status: "pending" }] }));
        const run = node(`console.log(require(${JSON.stringify(path.join(REPO, "agent", "persistence", "DataRoot"))}).defaultDataRoot())`, { WORKSPACE_ROOT: workspace, STRUCTURED_AI_DATA_HOME: data });
        assert.equal(run.status, 0, run.stderr);
        const root = run.stdout.trim();
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, "sessions", "old.json"), "utf8")).id, "old");
        assert.match(fs.readFileSync(path.join(root, "plan.json"), "utf8"), /kept/);
        assert.ok(fs.existsSync(path.join(workspace, ".agent", "plan.json")), "the old files are left in place");
    });

    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
