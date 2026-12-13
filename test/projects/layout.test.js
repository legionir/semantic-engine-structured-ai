"use strict";

/*
| The folder layout (agent/projects/Layout.js): one STRUCTURED_AI_ROOT,
| default ../structured-temp beside the install folder, with .system for
| the data home and <workspace>/projects/<name>/{agent,files} for every
| project; the default project is where the server works without -w, and
| the agent's state of a project sits beside its files, never inside them.
| Each case runs in its own process so the settings start from nothing.
*/

const assert = require("assert");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-layout-")));
const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.stack}`);
    }
}


/* the environment of a fresh process: none of the path settings unless given */
function environment(extra = {}) {

    const env = { ...process.env, AGENT_ENV_FILE: "none" };
    for (const key of ["STRUCTURED_AI_ROOT", "STRUCTURED_AI_WORKSPACE", "STRUCTURED_AI_DATA_HOME", "PROJECTS_ROOT", "WORKSPACE_ROOT"]) delete env[key];
    return { ...env, ...extra };
}


/* runs `code` in a fresh node and returns what it printed as JSON */
function evaluate(code, extra = {}, cwd = BASE) {

    const child = spawnSync(process.execPath, ["-e", code], { cwd, env: environment(extra), encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
}


const LAYOUT = JSON.stringify(path.join(REPO, "agent", "projects", "Layout.js"));


function freePort() {

    return new Promise(resolve => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}


async function main() {

    await test("the default root is ../structured-temp beside the install folder, whatever the current directory", () => {
        const layout = evaluate(`
            const Layout = require(${LAYOUT});
            const Store = require(${JSON.stringify(path.join(REPO, "agent", "projects", "ProjectStore.js"))});
            console.log(JSON.stringify({ ...Layout.describe(), dataHome: Store.resolveDataHome(), registry: Store.resolveRegistryPath() }));
        `);
        const root = path.resolve(REPO, "..", "structured-temp");
        assert.equal(layout.root, root);
        assert.equal(layout.workspace, "main");
        assert.equal(layout.system, path.join(root, ".system"));
        assert.equal(layout.dataHome, path.join(root, ".system"));
        assert.equal(layout.registry, path.join(root, ".system", "registry", "main.json"), "one registry per workspace");
        assert.equal(layout.projects, path.join(root, "main", "projects"));
        assert.equal(layout.widgets, path.join(root, "main", "widgets"));
        assert.equal(layout.default_project, path.join(root, "main", "projects", "default", "files"));
    });

    await test("a relative STRUCTURED_AI_ROOT is taken from the install folder; STRUCTURED_AI_WORKSPACE picks the workspace", () => {
        const layout = evaluate(`console.log(JSON.stringify(require(${LAYOUT}).describe()))`, {
            STRUCTURED_AI_ROOT: "../my-root",
            STRUCTURED_AI_WORKSPACE: "client-a"
        });
        assert.equal(layout.root, path.resolve(REPO, "..", "my-root"));
        assert.equal(layout.projects, path.resolve(REPO, "..", "my-root", "client-a", "projects"));
    });

    await test("a workspace name that is a path is refused", () => {
        const outcome = evaluate(`
            try { require(${LAYOUT}).describe(); console.log(JSON.stringify({ ok: true })); }
            catch (error) { console.log(JSON.stringify({ error: error.message })); }
        `, { STRUCTURED_AI_ROOT: BASE, STRUCTURED_AI_WORKSPACE: "../elsewhere" });
        assert.match(outcome.error, /STRUCTURED_AI_WORKSPACE must be a folder name/);
    });

    await test("a project is a folder in the workspace's projects; anything outside is refused", () => {
        const root = path.join(BASE, "root-a");
        const projects = path.join(root, "main", "projects");
        const outcome = evaluate(`
            const Layout = require(${LAYOUT});
            const attempt = input => { try { return Layout.projectFilesFor(input); } catch (error) { return { status: error.status, error: error.message }; } };
            console.log(JSON.stringify({
                folder: attempt({ folder: "shop" }),
                bare: attempt({ rootPath: "shop" }),
                dir: attempt({ rootPath: ${JSON.stringify(path.join(projects, "shop"))} }),
                files: attempt({ rootPath: ${JSON.stringify(path.join(projects, "shop", "files"))} }),
                outside: attempt({ rootPath: ${JSON.stringify(path.join(BASE, "elsewhere"))} }),
                deep: attempt({ rootPath: ${JSON.stringify(path.join(projects, "shop", "src"))} }),
                escape: attempt({ folder: "../x" }),
                none: attempt({}),
                folderOf: Layout.folderOf(${JSON.stringify(path.join(projects, "shop", "files"))}),
                agent: Layout.agentDirFor(${JSON.stringify(path.join(projects, "shop", "files"))}),
                notLaidOut: Layout.agentDirFor(${JSON.stringify(path.join(BASE, "elsewhere"))})
            }));
        `, { STRUCTURED_AI_ROOT: root });
        const shop = path.join(projects, "shop", "files");
        assert.deepEqual([outcome.folder, outcome.bare, outcome.dir, outcome.files], [shop, shop, shop, shop]);
        for (const refused of [outcome.outside, outcome.deep, outcome.escape, outcome.none]) assert.equal(refused.status, 400, JSON.stringify(refused));
        assert.match(outcome.outside.error, /Projects live in the workspace/);
        assert.equal(outcome.folderOf, "shop");
        assert.equal(outcome.agent, path.join(projects, "shop", "agent"));
        assert.equal(outcome.notLaidOut, null);
        assert.equal(fs.existsSync(root), false, "working out a path creates nothing");
    });

    await test("a project's state is in its agent folder, beside its files; the default project's too", () => {
        const root = path.join(BASE, "root-b");
        const projects = path.join(root, "main", "projects");
        const outcome = evaluate(`
            const { createProjectContext, registry } = require(${JSON.stringify(path.join(REPO, "agent", "projects"))});
            const DataRoot = require(${JSON.stringify(path.join(REPO, "agent", "persistence", "DataRoot.js"))});
            const record = registry().register({ rootPath: ${JSON.stringify(path.join(projects, "shop", "files"))}, createIfMissing: true });
            require("fs").mkdirSync(${JSON.stringify(path.join(projects, "default", "files"))}, { recursive: true });
            console.log(JSON.stringify({
                name: record.name,
                dataRoot: createProjectContext(record).dataRoot,
                defaultRoot: DataRoot.defaultDataRootFor(${JSON.stringify(path.join(projects, "default", "files"))}),
                defaultName: registry().resolveDefault(${JSON.stringify(path.join(projects, "default", "files"))}).name
            }));
        `, { STRUCTURED_AI_ROOT: root });
        assert.equal(outcome.name, "shop", "the folder names the project, not files/");
        assert.equal(outcome.dataRoot, path.join(projects, "shop", "agent"));
        assert.equal(outcome.defaultRoot, path.join(projects, "default", "agent"));
        assert.equal(outcome.defaultName, "default");
        assert.ok(fs.existsSync(path.join(root, ".system", "registry", "main.json")));
    });

    await test("the server without -w works in the default project and keeps the agent's files out of it", async () => {
        const root = path.join(BASE, "root-c");
        const port = await freePort();
        const token = "layout-token-abcdefghijklmnopqrstuvwxyz";
        const child = spawn(process.execPath, [path.join(REPO, "bin", "agent.js"), "--serve", String(port), "--host", "127.0.0.1"], {
            cwd: REPO,
            env: environment({
                STRUCTURED_AI_ROOT: root,
                AGENT_CONSOLE_TOKEN: token,
                AGENT_BASE_URL: "http://127.0.0.1:9/v1",
                AGENT_API_KEY: "stub",
                ENDPOINT_MAIN_MODEL: "stub",
                ENDPOINT_L1_MODEL: "stub",
                PROCESS_SANDBOX_MODE: "test"
            }),
            stdio: ["ignore", "pipe", "pipe"]
        });
        let output = "";
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { output += chunk; });

        try {
            const started = Date.now();
            let state = null;
            while (!state && Date.now() - started < 20000) {
                try {
                    const response = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${token}` } });
                    if (response.ok) state = await response.json();
                } catch {
                    await new Promise(resolve => setTimeout(resolve, 150));
                }
            }
            assert.ok(state, `the server did not answer: ${output}`);

            assert.match(output, new RegExp(`http://127\\.0\\.0\\.1:${port}\\b`));
            assert.equal(output.includes(token), false, "neither startup stream prints the console token");
            assert.equal(output.includes("?token="), false, "the startup URL carries no credential");
            const files = path.join(root, "main", "projects", "default", "files");
            assert.equal(state.workspace, files);
            assert.equal(state.workspace_dir, path.join(root, "main"), "the bottom bar names the workspace");
            assert.ok(fs.statSync(files).isDirectory());
            assert.ok(fs.existsSync(path.join(root, "main", "projects", "default", "agent", "project.json")), "the project file is in agent/");
            assert.equal(fs.existsSync(path.join(files, ".agent")), false, "nothing of the agent's lands in the project's files");
            assert.ok(fs.existsSync(path.join(root, ".system", "logs")), "logs are in .system");
        } finally {
            child.kill("SIGTERM");
            await new Promise(resolve => child.once("close", resolve));
        }
    });

    await test("the CLI explains missing token configuration before starting in token mode", () => {
        const root = path.join(BASE, "root-no-token");
        const child = spawnSync(process.execPath, [path.join(REPO, "bin", "agent.js"), "--serve", "7777"], {
            cwd: REPO,
            env: environment({ STRUCTURED_AI_ROOT: root, AGENT_CONSOLE_TOKEN: "",
                AGENT_CONSOLE_PASSWORD_REQUIRED: "false", PROCESS_SANDBOX_MODE: "test" }),
            encoding: "utf8", timeout: 3000
        });
        assert.equal(child.error, undefined);
        assert.notEqual(child.status, 0, child.stderr);
        assert.match(child.stderr, /Set AGENT_CONSOLE_TOKEN in a private environment/);
        assert.equal(child.stdout.includes("structured-ai console"), false);
    });

    fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
