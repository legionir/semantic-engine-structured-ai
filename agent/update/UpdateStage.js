"use strict";

/*
|--------------------------------------------------------------------------
| Self-update: the new version, prepared and tried beside the live one
|--------------------------------------------------------------------------
|
| prepare()  checks the target out in <install>/.update/stage (a git
|            worktree: the live checkout is not touched) and gives it its
|            dependencies: `npm ci` when package.json or the lock changed,
|            otherwise a link to the live node_modules.
| verify()   starts the staged console once, on a free loopback port,
|            with its own empty data folders and token, and waits until
|            /api/health and the page answer. A version that cannot start
|            here is never switched to.
|
| The stage sits inside the installation on purpose: its node_modules
| moves into place with one rename (same filesystem).
*/

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const Swap = require("./UpdateSwap");
const UpdateGit = require("./UpdateGit");

const TIMEOUTS = Object.freeze({ npmMs: 15 * 60 * 1000, bootMs: 90000, stopMs: 5000 });


function stageOf(install) {

    return path.join(Swap.dirOf(install), "stage");
}


/* npm beside this Node (a service's PATH often lacks it), else the one on PATH */
function npmCommand() {

    const bin = path.dirname(process.execPath);
    const cli = [
        path.join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
        path.join(bin, "node_modules", "npm", "bin", "npm-cli.js")
    ].find(file => fs.existsSync(file));

    if (cli) return { file: process.execPath, args: [cli], shell: false };

    return { file: process.platform === "win32" ? "npm.cmd" : "npm", args: [], shell: process.platform === "win32" };
}


/* a command's exit, with the tail of what it printed; killed at the timeout or on abort */
function run(file, args, { cwd, env, timeoutMs, signal, shell = false }) {

    return new Promise((resolve, reject) => {

        const child = spawn(file, args, { cwd, env, shell, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let tail = "";
        const keep = chunk => {
            tail = (tail + chunk.toString("utf8")).slice(-4000);
        };
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        const abort = () => child.kill("SIGKILL");

        signal?.addEventListener("abort", abort, { once: true });
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        child.on("error", error => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", code => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            if (signal?.aborted) reject(Object.assign(new Error("cancelled"), { cancelled: true }));
            else if (code === 0) resolve(tail);
            else reject(new Error(`${path.basename(args[0] || file)} exited with ${code === null ? "a timeout" : `code ${code}`}: ${tail.trim().split("\n").slice(-6).join(" ").slice(0, 600)}`));
        });
    });
}


/* the live install has dev dependencies (a developer checkout): keep them */
function hasDevDependencies(install) {

    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(install, "package.json"), "utf8"));
        return Object.keys(manifest.devDependencies || {}).some(name => fs.existsSync(path.join(install, "node_modules", name)));
    } catch {
        return false;
    }
}


async function prepare(install, { commit, installModules, signal, log = () => {} }) {

    const stage = stageOf(install);

    Swap.cleanup(install);
    fs.mkdirSync(Swap.dirOf(install), { recursive: true });
    await UpdateGit.git(install, ["worktree", "add", "--quiet", "--detach", "--force", stage, commit]);

    if (installModules) {
        const npm = npmCommand();
        const args = [...npm.args, "ci", "--no-audit", "--no-fund", "--loglevel=error", ...(hasDevDependencies(install) ? [] : ["--omit=dev"])];
        log("npm ci");
        await run(npm.file, args, { cwd: stage, env: { ...process.env }, timeoutMs: TIMEOUTS.npmMs, signal, shell: npm.shell });
    } else if (fs.existsSync(path.join(install, "node_modules"))) {
        fs.symlinkSync(path.join(install, "node_modules"), path.join(stage, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    }

    return stage;
}


function freePort() {

    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}


function get(port, pathname, token) {

    return new Promise(resolve => {
        const request = http.get({ host: "127.0.0.1", port, path: pathname, headers: token ? { authorization: `Bearer ${token}` } : {}, timeout: 3000 }, response => {
            response.resume();
            response.on("end", () => resolve(response.statusCode));
        });
        request.on("timeout", () => request.destroy());
        request.on("error", () => resolve(0));
    });
}


/* the staged console, started once with empty data; resolves when it answers, rejects with why not */
async function verify(stage, { signal, timeoutMs = TIMEOUTS.bootMs } = {}) {

    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "structured-ai-update-"));
    const port = await freePort();
    const token = crypto.randomBytes(24).toString("base64url");
    const env = {
        ...process.env,
        AGENT_ENV_FILE: "none",
        AGENT_CONSOLE_TOKEN: token,
        AGENT_CONSOLE_PASSWORD_REQUIRED: "false",
        CONSOLE_BASE_PATH: "",
        STRUCTURED_AI_ROOT: path.join(scratch, "root"),
        STRUCTURED_AI_DATA_HOME: path.join(scratch, "data"),
        WORKSPACE_ROOT: path.join(scratch, "workspace"),
        PROJECTS_ROOT: path.join(scratch, "projects")
    };

    fs.mkdirSync(env.WORKSPACE_ROOT, { recursive: true });

    const child = spawn(process.execPath, [path.join(stage, "bin", "agent.js"), "--serve", String(port), "--host", "127.0.0.1"], { cwd: stage, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let exited = null;

    child.stdout.on("data", chunk => (output = (output + chunk).slice(-3000)));
    child.stderr.on("data", chunk => (output = (output + chunk).slice(-3000)));
    child.on("exit", code => (exited = code === null ? "a signal" : `code ${code}`));
    child.on("error", error => (exited = error.message));

    try {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (signal?.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
            if (exited) throw new Error(`the new version exited (${exited}) while starting: ${tailOf(output)}`);
            if (await get(port, "/api/health", token) === 200) {
                const page = await get(port, "/", token);
                if (page === 200) return true;
                throw new Error(`the new version started but its page answered ${page}`);
            }
            await new Promise(resolve => setTimeout(resolve, 400));
        }
        throw new Error(`the new version did not answer within ${Math.round(timeoutMs / 1000)} s: ${tailOf(output)}`);
    } finally {
        await stop(child, () => exited);
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
}


/* the error line a crash printed (not its stack), else the last lines */
function tailOf(output) {

    const lines = String(output || "").trim().split("\n").map(line => line.trim()).filter(Boolean);
    const error = lines.find(line => /\b\w*Error\b|^agent:/.test(line) && !/^at /.test(line));

    return (error || lines.slice(-4).join(" ") || "no output").slice(0, 600);
}


async function stop(child, exited) {

    if (exited()) return;

    child.kill("SIGTERM");

    for (let waited = 0; !exited() && waited < TIMEOUTS.stopMs; waited += 100) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    if (!exited()) child.kill("SIGKILL");
}


module.exports = { TIMEOUTS, hasDevDependencies, npmCommand, prepare, stageOf, verify };
