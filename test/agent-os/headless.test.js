"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { once } = require("events");
const { waitFor } = require("../helpers/wait-for");
const { restoreFixture } = require("./fixtures/packed-portability");
const { checkPackedOwnerState } = require("./fixtures/packed-owner-state");
const { checkAuthoringWalkthrough } = require("./fixtures/packed-authoring");
const { checkEditorOnFirstBoot, checkEditorAfterRestart } = require("./fixtures/packed-editor");
const { checkPackedFileSearch } = require("./fixtures/packed-file-search");
const distribution = path.resolve(process.argv[2] || path.join(__dirname, "../.."));
const cli = path.join(distribution, "bin/agent.js");
const linkedCli = process.argv[3] && path.resolve(process.argv[3]);
const catalogCli = path.join(distribution, "bin/agent-os-catalog.js");
const cardFile = path.join(distribution, "docs/agent-os/example-card.json");
const card = JSON.parse(fs.readFileSync(cardFile, "utf8"));
const project = { id: "prj-headless-restart", name: "Headless restart fixture", folder: "fixture-project", createIfMissing: true, autoStart: false };
const token = "agent-os-local-headless-test-fixture";
const scoped = "agent-os-local-headless-reader-fixture";

async function freePort() {
    const server = net.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os headless café-"));
    const store = path.join(root, "catalog");
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace);
    fs.mkdirSync(store, { mode: 0o700 });
    let savedNote, projectTasks, savedEdit;
    try {
        const env = {
            AGENT_ENV_FILE: "none", WORKSPACE_ROOT: workspace, HOME: root,
            PROJECTS_ROOT: path.join(root, "projects"), AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: token,
            STRUCTURED_AI_ROOT: path.join(root, "app"), STRUCTURED_AI_DATA_HOME: path.join(root, "data"),
            AGENT_OS_DECLARATIVE_CATALOG: store, AGENT_OS_ENABLE_NOTES: "1", AGENT_VERBOSE: "0", CONSOLE_FILE_LIST_MAX: "100",
            AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [project.id], permissions: ["project:read"] } })
        };
        for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
        function catalog(...args) {
            return JSON.parse(execFileSync(process.execPath, [catalogCli, store, ...args], { cwd: workspace, env, timeout: 10_000, encoding: "utf8" }));
        }
        if (linkedCli) {
            assert.equal(fs.realpathSync(linkedCli), fs.realpathSync(cli), "global bin points to the packed CLI");
            const pkg = JSON.parse(fs.readFileSync(path.join(distribution, "package.json"), "utf8"));
            const version = execFileSync(linkedCli, ["--version"], { cwd: workspace, env, timeout: 10000, encoding: "utf8" });
            assert.equal(version.trim(), pkg.version);
        }
        checkPackedOwnerState({ distribution, root, cwd: workspace, env });
        const before = catalog("doctor");
        assert.equal(before.worker, "one-shot-manifest-validation");
        assert.equal(before.catalog.entries, 0);
        assert.equal(before.queue.entries, 0);
        const { card: authored, taskId } = checkAuthoringWalkthrough({ cli: catalogCli, root, store, cwd: workspace, env, catalog });
        const portable = restoreFixture({ distribution, root, store, cwd: workspace, env, card });
        const widgetCopy = path.join(root, "offline Home widget copy");
        fs.mkdirSync(widgetCopy, { mode: 0o700 });
        fs.writeFileSync(path.join(widgetCopy, "sample-note.json"), JSON.stringify({ title: "Headless sample", text: "Fixture text remains private" }), { mode: 0o600 });
        const registryBefore = fs.readFileSync(path.join(store, "catalog.json"));
        const widgetPlan = catalog("plan-widget-import", widgetCopy);
        assert.equal(widgetPlan.kind, "widget-migration-plan");
        assert.deepEqual(widgetPlan.widgets.map(row => [row.widgetId, row.result]), [["sample-note", "copy-eligible"]]);
        assert.doesNotMatch(JSON.stringify(widgetPlan), /Fixture text remains private/);
        assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), registryBefore);
        const copied = [];
        if (process.platform === "linux") {
            const widgetSource = path.join(widgetCopy, "sample-note.json");
            const widgetBytes = fs.readFileSync(widgetSource);
            const review = catalog("review-widget-copy", widgetCopy, "1.0.0", "sample-note");
            assert.equal(review.activation, "disabled");
            assert.doesNotMatch(JSON.stringify(review), /Fixture text remains private/);
            assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), registryBefore);
            const result = catalog("apply-widget-copy", widgetCopy, "1.0.0", review.reviewSha256, "sample-note");
            assert.deepEqual(result.widgets, review.widgets);
            assert.deepEqual(fs.readFileSync(widgetSource), widgetBytes);
            copied.push(...result.widgets);
        }
        for (const attempt of [1, 2]) {
            const port = await freePort();
            const base = `http://127.0.0.1:${port}`;
            const args = ["--serve", String(port), "--host", "127.0.0.1"];
            const proc = spawn(linkedCli || process.execPath, linkedCli ? args : [cli, ...args], {
                cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
            });
            let output = "";
            proc.stdout.on("data", part => { output = (output + part).slice(-1500); });
            proc.stderr.on("data", part => { output = (output + part).slice(-1500); });
            const closed = once(proc, "close");
            try {
                await waitFor(async () => {
                    assert.equal(proc.exitCode, null, output);
                    return output.includes(base);
                }, { label: `headless console start #${attempt}`, timeoutMs: 10_000 });
                const headers = { authorization: `Bearer ${token}` };
                const health = await fetch(`${base}/api/health`, { headers, signal: AbortSignal.timeout(5000) });
                assert.equal(health.status, 200);
                assert.equal(typeof (await health.json()).status, "string");
                const cards = await fetch(`${base}/api/agent-os/v1/cards`, { headers, signal: AbortSignal.timeout(5000) });
                assert.equal(cards.status, 200);
                const desktopCards = (await cards.json()).cards;
                assert.deepEqual(desktopCards.find(row => row.id === authored.id), {
                    id: authored.id, name: authored.name, version: authored.version, status: "installed", body: authored.view.body
                }, "the card made from the documented manifest is visible on both boots");
                assert.deepEqual(desktopCards.find(row => row.id === portable.id), {
                    id: portable.id, name: portable.name, version: portable.version, body: null, status: "disabled"
                }, "the portable card remains disabled on both boots");
                for (const { packageId, version } of copied) {
                    assert.deepEqual(desktopCards.find(row => row.id === packageId), {
                        id: packageId, name: "Headless sample", version, kind: "widget", section: "Widgets", status: "disabled", body: null
                    }, "the reviewed static widget stays disabled and its body is withheld across both Core boots");
                    assert.doesNotMatch(JSON.stringify(desktopCards), /Fixture text remains private/);
                }
                assert.ok(!JSON.stringify(desktopCards).includes(portable.withheldBody));
                assert.ok(!desktopCards.some(row => row.id === portable.omitted));
                const desktop = await fetch(`${base}/desktop.html`, { signal: AbortSignal.timeout(5000) });
                assert.equal(desktop.status, 200);
                assert.match(await desktop.text(), /Agent OS Desktop/);
                const module = await fetch(`${base}/desktop/main.js`, { signal: AbortSignal.timeout(5000) });
                assert.equal(module.status, 200);
                assert.match(module.headers.get("content-type"), /javascript/);
                await module.arrayBuffer();
                for (const asset of ["project-symbols.js", "ctags-summary.mjs", "project-database.js", "sqlite-tables-summary.mjs"]) {
                    const source = await fetch(`${base}/desktop/${asset}`, { signal: AbortSignal.timeout(5000) });
                    assert.equal(source.status, 200, `${asset} is included in the runtime package`);
                    assert.match(source.headers.get("content-type"), /javascript/);
                    await source.arrayBuffer();
                }
                const console = await fetch(`${base}/console`, { signal: AbortSignal.timeout(5000) });
                assert.equal(console.status, 200);
                await console.arrayBuffer();
                const notes = `${base}/api/agent-os/v1/notes`;
                if (attempt === 1) {
                    const saved = await fetch(notes, { method: "PUT", headers: { ...headers, "content-type": "application/json" },
                        body: JSON.stringify({ revision: 0, text: "Headless note fixture\r\nSecond line" }), signal: AbortSignal.timeout(5000) });
                    assert.equal(saved.status, 200);
                    savedNote = await saved.json();
                    assert.equal(savedNote.revision, 1);
                    assert.equal(savedNote.text, "Headless note fixture\nSecond line");
                    const created = await fetch(`${base}/api/projects`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
                        body: JSON.stringify(project), signal: AbortSignal.timeout(5000) });
                    const createdText = await created.text();
                    assert.equal(created.status, 201, createdText);
                    const location = JSON.parse(createdText).project.rootPath;
                    assert.equal(path.resolve(location), path.resolve(root, "projects", project.folder, "files"));
                    savedEdit = await checkEditorOnFirstBoot({ base, location, projectId: project.id, headers, reader: { authorization: `Bearer ${scoped}` }, distribution });
                    await checkPackedFileSearch({ base, location, projectId: project.id, headers, reader: { authorization: `Bearer ${scoped}` } });
                    const projectCard = path.join(root, "project-card.json");
                    fs.writeFileSync(projectCard, JSON.stringify({ ...card, scope: { kind: "project", id: project.id } }));
                    const { taskId: local } = catalog("queue-validation", projectCard, "--hold-for-review", "true");
                    assert.deepEqual(catalog("approve-review", local), { changed: true });
                    assert.deepEqual(catalog("work-once"), { taskId: local, accepted: true });
                    const before = await fetch(`${base}/api/projects/${project.id}/desktop-summary?view=manifest-validation`, { headers, signal: AbortSignal.timeout(5000) });
                    assert.equal(before.status, 200);
                    projectTasks = await before.json();
                    assert.deepEqual(projectTasks.tasks.map(row => [row.task_id, row.status, row.checkpoint_recorded, row.review.decision]),
                        [[local, "completed", true, "approved"]]);
                    const events = path.join(path.dirname(location), "agent", "eventstore");
                    fs.mkdirSync(events, { recursive: true });
                    const at = Date.now() - 5 * 60 * 1000;
                    const day = new Date(at).toISOString().slice(0, 10);
                    // Old data: no live bus producer emits this fixture in either Core.
                    fs.writeFileSync(path.join(events, `${day}.jsonl`), JSON.stringify({
                        project_id: project.id, type: "approval:resolved", at, approved: true, id: "private-headless-decision-fixture"
                    }) + "\n");
                } else {
                    const reader = { authorization: `Bearer ${scoped}` };
                    await checkEditorAfterRestart({ base, projectId: project.id, headers, reader, expected: savedEdit });
                    const own = await fetch(`${base}/api/projects/${project.id}/desktop-summary`, { headers: reader, signal: AbortSignal.timeout(5000) });
                    assert.equal(own.status, 200);
                    assert.equal((await own.json()).project_id, project.id);
                    for (const endpoint of ["cards", "validation-status"]) {
                        const denied = await fetch(`${base}/api/agent-os/v1/${endpoint}`, { headers: reader, signal: AbortSignal.timeout(5000) });
                        assert.equal(denied.status, 403);
                        assert.ok(!(await denied.text()).includes(portable.id));
                    }
                    const refused = await fetch(notes, { method: "PUT", headers: { ...reader, "content-type": "application/json" },
                        body: JSON.stringify({ revision: savedNote.revision, text: "must not be saved" }), signal: AbortSignal.timeout(5000) });
                    assert.equal(refused.status, 403);
                    await refused.arrayBuffer();
                    const restartedNote = await fetch(notes, { headers, signal: AbortSignal.timeout(5000) });
                    assert.equal(restartedNote.status, 200);
                    assert.deepEqual(await restartedNote.json(), savedNote);
                    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(store, "notes.json"), "utf8")), savedNote);
                    const unauthorized = await fetch(`${base}/api/projects/${project.id}`, { signal: AbortSignal.timeout(5000) });
                    assert.equal(unauthorized.status, 401);
                    await unauthorized.arrayBuffer();
                    const restored = await fetch(`${base}/api/projects/${project.id}`, { headers, signal: AbortSignal.timeout(5000) });
                    assert.equal(restored.status, 200);
                    assert.equal((await restored.json()).project.name, project.name);
                    const activity = await fetch(`${base}/api/projects/${project.id}/desktop-summary`, { headers, signal: AbortSignal.timeout(5000) });
                    assert.equal(activity.status, 200);
                    const recent = await activity.text();
                    const after = await fetch(`${base}/api/projects/${project.id}/desktop-summary?view=manifest-validation`, { headers, signal: AbortSignal.timeout(5000) });
                    assert.equal(after.status, 200);
                    assert.deepEqual(await after.json(), projectTasks, "project validation and its decision survive a real Core restart");
                    assert.doesNotMatch(recent, /private-headless-decision-fixture/);
                    assert.ok(JSON.parse(recent).events.some(row => row.type === "approval:resolved" && row.decision === "approved"));
                }
            } finally {
                proc.kill();
                const guard = setTimeout(() => proc.kill("SIGKILL"), 5000);
                try {
                    const [code, signal] = await closed;
                    if (process.platform !== "win32") assert.ok(code === 0 || signal === "SIGTERM", `headless process clean termination: ${code}/${signal}`);
                } finally { clearTimeout(guard); }
            }
        }
        const rows = catalog("tasks");
        assert.equal(rows.length, 2);
        assert.equal(rows[0].id, taskId);
        assert.equal(rows[0].status, "completed");
        assert.equal(rows[0].result, "manifest-valid");
        assert.equal(rows[0].attempts.length, 1);
        const after = catalog("doctor");
        assert.equal(after.catalog.entries, 2 + copied.length);
        assert.equal(after.queue.entries, 2);
        assert.equal(after.queue.running, 0);
        assert.equal(after.notes.hasSavedNote, true);
        console.log("1/1 headless restart, diagnostics, disabled package portability, scoped refusals, note, project activity and manifest validation passed");
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
