"use strict";

/*
|--------------------------------------------------------------------------
| A throwaway copy of the runtime (plan T1)
|--------------------------------------------------------------------------
|
| Tests that prove a live edit of a shipped file (a registry catalogue, a
| prompt) takes effect used to edit the checkout and put the file back.
| A test killed in between left the repository broken, and a test running
| in parallel saw the edited file. They now edit a copy:
|
|   const { root, file, run } = agentCopy();
|   fs.writeFileSync(file("agent/registry/policy.json"), ...);
|   const answer = run(`...script using runtime = require(AGENT)...`);
|
| run() executes the script in its own Node process against the copy
| (AGENT is the copy's agent.js), with a fresh workspace and data home,
| and returns the JSON the script printed last. remove() deletes it all.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");


function agentCopy() {

    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-copy-")));

    fs.cpSync(path.join(REPO, "agent"), path.join(root, "agent"), { recursive: true });
    fs.copyFileSync(path.join(REPO, "package.json"), path.join(root, "package.json"));

    const modules = path.join(REPO, "node_modules");
    if (fs.existsSync(modules)) {
        fs.symlinkSync(modules, path.join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    }

    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace);

    const file = relative => path.join(root, ...relative.split("/"));

    function run(source, env = {}) {

        const prelude = `const AGENT = ${JSON.stringify(file("agent/agent.js"))};\n`;
        const child = spawnSync(process.execPath, ["-e", `${prelude}(async () => {\n${source}\n})().catch(error => { console.error(error && error.stack || error); process.exit(1); });`], {
            cwd: root,
            encoding: "utf8",
            timeout: 60000,
            env: {
                ...process.env,
                WORKSPACE_ROOT: workspace,
                STRUCTURED_AI_DATA_HOME: path.join(root, "data-home"),
                ...env
            }
        });

        if (child.status !== 0) {
            throw new Error(`the script on the copy failed (${child.status}):\n${child.stderr || child.stdout}`);
        }

        const lines = String(child.stdout).trim().split("\n");
        return JSON.parse(lines[lines.length - 1]);
    }

    function remove() {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    return { root, file, run, remove };
}


module.exports = { agentCopy, REPO };
