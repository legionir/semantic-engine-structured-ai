"use strict";

/*
|--------------------------------------------------------------------------
| agent doctor — is this server ready? (roadmap P1-08)
|--------------------------------------------------------------------------
|
| One command after installing on a fresh VPS: every check prints one line
| with what was found and, when something is wrong, what to do about it.
|
|   ok    ready
|   warn  works, but something is missing or risky (exit code stays 0)
|   fail  the console will not work as configured (exit code 1)
|
| Checks: the Node.js version, git, the MCP prerequisites (npx, uvx,
| python), the port the console would listen on, that the data home, the
| workspace and the projects root can be written, the secret store's file
| permissions, the console token, the model endpoint, free memory and
| disk, and the process sandbox (SandboxDoctor).
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const Settings = require("../config");
const EnvFile = require("../config/EnvFile");
const Layout = require("../projects/Layout");
const SystemOverlap = require("../projects/SystemOverlap");
const ModelCatalog = require("../providers/ModelCatalog");
const { providerChecks } = require("./ProviderDoctor");
const { resolveDataHome } = require("../projects/ProjectStore");
const PACKAGE = require("../../package.json");


function check(name, status, detail, hint) {

    return { name, status, detail, ...(hint ? { hint } : {}) };
}


/* the one folder everything lives in (agent/projects/Layout.js) */
function layoutCheck() {

    try {
        const layout = Layout.describe();
        return check("layout", "ok", `${layout.root}: workspace ${layout.workspace}, projects in ${layout.projects}, system files in ${layout.system}`);
    } catch (error) {
        return check("layout", "fail", error.message, "set STRUCTURED_AI_ROOT to a folder and STRUCTURED_AI_WORKSPACE to a folder name");
    }
}


/* which .env the command line loaded (agent/config/EnvFile.js) */
function envFileCheck() {

    const result = EnvFile.loaded();

    if (!result) return check(".env", "ok", "no .env file: settings come from the environment and the console");

    const kept = result.skipped.length ? `; ${result.skipped.length} already set in the environment kept their value` : "";
    return check(".env", "ok", `${result.keys.length} variable(s) from ${result.file}${kept}`);
}


function nodeCheck(engines) {

    const wanted = Number(String(engines || ">=20").replace(/[^0-9.]/g, "").split(".")[0]) || 20;
    const major = Number(process.versions.node.split(".")[0]);

    return major >= wanted
        ? check("node", "ok", `Node.js ${process.version}`)
        : check("node", "fail", `Node.js ${process.version}; ${engines} is required`, `install Node.js ${wanted} or newer (for example from https://nodejs.org or with nvm)`);
}


function gitCheck(runner) {

    const result = runner("git", ["--version"], { encoding: "utf8", timeout: 10000, windowsHide: true });

    if (result.error || result.status !== 0) {

        return check(
            "git",
            "warn",
            "git was not found",
            "install git (apt install git): the git tools and new projects from a URL need it"
        );
    }

    return check("git", "ok", String(result.stdout || "").trim());
}


function prerequisiteChecks() {

    try {

        const prerequisites = require("../mcp/McpPrerequisites");

        return prerequisites.check(["npx", "uvx", "python"]).map(item =>
            item.ok
                ? check(item.id, "ok", `${item.label}: ${item.path || "found"}`)
                : check(item.id, "warn", `${item.label} was not found (only needed by MCP servers that use it)`, item.hint)
        );

    } catch (error) {

        return [check("mcp prerequisites", "warn", `could not be checked: ${error.message}`)];
    }
}


function portCheck(host, port, explicit = true) {

    return new Promise(resolve => {

        const server = net.createServer();

        server.once("error", error => {

            resolve(
                error.code === "EADDRINUSE"
                    ? check("port", explicit ? "fail" : "warn", `${host}:${port} is already in use`, `stop what listens there (ss -ltnp | grep :${port}) or serve on another port: agent -s <port>`)
                    : error.code === "EACCES"
                        ? check("port", "fail", `${host}:${port} needs privileges`, "use a port above 1024 and put a reverse proxy (Caddy, nginx) in front for 443")
                        : check("port", "fail", `${host}:${port} cannot be used: ${error.code || error.message}`)
            );
        });

        server.listen(port, host, () => {
            server.close(() => resolve(check("port", "ok", `${host}:${port} is free`)));
        });
    });
}


function writable(label, folder, hint) {

    try {

        fs.mkdirSync(folder, { recursive: true });

        const probe = path.join(folder, `.doctor-${process.pid}-${Date.now()}`);

        fs.writeFileSync(probe, "ok");
        fs.rmSync(probe, { force: true });

        return check(label, "ok", `${folder} is writable`);

    } catch (error) {

        return check(label, "fail", `${folder} cannot be written (${error.code || error.message})`, hint);
    }
}


function secretFileCheck(dataHome) {

    if (process.platform === "win32") {
        return null;
    }

    const loose = [];

    /* plan S9: the key file may be configured outside the data home */
    let keyFile = path.join(dataHome, "secrets.key");
    try { keyFile = require("../secrets/SecretStore").keyFile(); } catch { /* default location */ }

    for (const file of [keyFile, path.join(dataHome, "secrets.enc")]) {

        const name = path.dirname(file) === dataHome ? path.basename(file) : file;

        /* not created yet: nothing to check */
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        const mode = stat ? stat.mode & 0o777 : 0;

        if (mode & 0o077) {
            loose.push(`${name} (${mode.toString(8)})`);
        }
    }

    return loose.length === 0
        ? check("secret store", "ok", "secret files are private to this user (or not created yet)")
        : check("secret store", "warn", `readable by other users: ${loose.join(", ")}`, `chmod 600 ${[keyFile, path.join(dataHome, "secrets.enc")].join(" ")}`);
}


function consoleTokenCheck(settings, host) {

    const token = String(settings.get("AGENT_CONSOLE_TOKEN") || "");
    const publicHost = host && host !== "127.0.0.1" && host !== "localhost" && host !== "::1";

    if (token.length >= 24) {
        return check("console token", "ok", "AGENT_CONSOLE_TOKEN is set");
    }

    if (token) {
        return check("console token", "warn", "AGENT_CONSOLE_TOKEN is short", "use at least 24 random characters: openssl rand -base64 32");
    }

    return check(
        "console token",
        publicHost ? "warn" : "ok",
        publicHost
            ? `no AGENT_CONSOLE_TOKEN: a random token is printed at every start, so bookmarks break after a restart`
            : "no AGENT_CONSOLE_TOKEN: a random token is printed at start",
        publicHost ? "set AGENT_CONSOLE_TOKEN in the service environment (see deploy/structured-ai.env.example)" : null
    );
}


function isLoopbackUrl(value) {
    try {
        const host = new URL(value).hostname.replace(/^\[|\]$/g, "");
        return host === "localhost" || host === "::1" || /^127\./.test(host);
    } catch {
        return false;
    }
}


/*
| Plan I3: "Ready" only when the endpoint answered. One GET of its model
| list (Ollama: /api/tags) with a 10 s limit: unreachable or a refused key
| fails, a configured model it does not list is a warning. A local Ollama
| (or any loopback endpoint) needs no key. Plan I4: the OpenAI-compatible
| provider pointed at Ollama's :11434/v1 is warned about, because that
| route ignores the context window and Ollama cuts the prompt silently.
*/
async function endpointCheck(settings, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {

    const catalog = ModelCatalog;
    const provider = String(settings.get("AGENT_PROVIDER") || "openai-compatible");
    const key = String(settings.get("AGENT_API_KEY") || "");
    const model = String(settings.get("ENDPOINT_MAIN_MODEL") || "");
    const defaults = { ollama: "http://localhost:11434", openai: "https://api.openai.com/v1", anthropic: "https://api.anthropic.com", gemini: "https://generativelanguage.googleapis.com", openrouter: "https://openrouter.ai/api/v1" };
    const base = String(settings.get("AGENT_BASE_URL") || defaults[provider] || "");
    const keyless = provider === "ollama" || isLoopbackUrl(base);
    const hasKey = Boolean(key) && key !== "your-api-key";
    const keyHint = "set AGENT_BASE_URL, AGENT_API_KEY and ENDPOINT_MAIN_MODEL, or configure the providers in the console's LLM settings";

    if (!hasKey && !keyless) {
        return check("model endpoint", "warn", `AGENT_API_KEY is not set (base URL ${base || "default"})`, keyHint);
    }

    const ollamaByCompat = provider !== "ollama" && /:11434(\/v1)?\/?$/.test(base);

    let request;

    try {
        request = catalog.requestFor({ provider, baseUrl: base, apiKey: hasKey ? key : "", store: settings });
    } catch {
        return check("model endpoint", "ok", `${base || "default base URL"} with an API key (${provider} is not probed)`);
    }

    let response;
    let payload = null;

    try {
        response = await fetchImpl(request.url, { headers: request.headers, signal: AbortSignal.timeout(timeoutMs) });
        try { payload = await response.json(); } catch { payload = null; }
    } catch (error) {
        /* the built-in default address nobody chose is only a warning: the
           console still starts and the providers can be set up there */
        const chosen = hasKey || typeof settings.sourceOf !== "function" || settings.sourceOf("AGENT_BASE_URL") !== "default";
        return check("model endpoint", chosen ? "fail" : "warn", `${base} did not answer (${error && error.name === "TimeoutError" ? `no reply in ${timeoutMs / 1000} s` : (error.cause && (error.cause.code || (error.cause.errors && error.cause.errors[0] && error.cause.errors[0].code))) || error.message})`, "start the model server or correct AGENT_BASE_URL");
    }

    if (response.status === 401 || response.status === 403) {
        return check("model endpoint", "fail", `${base} refused the API key (${response.status})`, "check AGENT_API_KEY (or the provider's key in the console's LLM settings)");
    }

    if (!response.ok) {
        return check("model endpoint", "fail", `${base} answered ${response.status} to ${new URL(request.url).pathname}`, keyHint);
    }

    const names = catalog.modelNames(payload);
    const listed = !model || names.length === 0 || names.some(name => name === model || name === `${model}:latest` || name.replace(/:latest$/, "") === model);

    if (ollamaByCompat) {
        return check("model endpoint", "warn", `${base} is Ollama through the OpenAI-compatible route: the context window is not sent and long prompts are cut silently`, "set AGENT_PROVIDER=ollama and AGENT_BASE_URL=http://localhost:11434");
    }

    if (!listed) {
        return check("model endpoint", "warn", `${base} answered, but does not list the model "${model}"`, `pick one of: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ", …" : ""}`);
    }

    return check("model endpoint", "ok", `${base} answered${model ? `; model ${model} is available` : ""}`);
}


function resourceChecks() {

    try {

        const resources = require("../runtime/SystemResources").snapshot();
        const checks = [];
        const availableMb = Math.round(resources.memory.available_bytes / (1024 * 1024));

        checks.push(
            resources.warnings.some(item => item.kind === "memory")
                ? check("memory", "warn", `${availableMb} MB available of ${Math.round(resources.memory.total_bytes / (1024 * 1024))} MB`, "add swap or memory; each running project needs roughly 150-300 MB")
                : check("memory", "ok", `${availableMb} MB available, ${resources.cpu.cores} CPU core(s)`)
        );

        for (const disk of resources.disks) {

            if (disk.error) {
                continue;
            }

            const freeMb = Math.round(disk.free_bytes / (1024 * 1024));
            const low = resources.warnings.some(item => item.kind === "disk" && item.path === disk.path);

            checks.push(
                low
                    ? check(`disk (${disk.label})`, "warn", `${freeMb} MB free at ${disk.path}`, "free some space: clones, node_modules and browser downloads need room")
                    : check(`disk (${disk.label})`, "ok", `${freeMb} MB free at ${disk.path}`)
            );
        }

        return checks;

    } catch (error) {

        return [check("resources", "warn", `could not be measured: ${error.message}`)];
    }
}


function sandboxCheck() {

    try {

        const sandbox = require("../tools/process/SandboxDoctor").diagnose();

        return check(
            "process sandbox",
            sandbox.ok ? "ok" : "warn",
            `mode ${sandbox.mode}, ${sandbox.status}${sandbox.engine && sandbox.engine !== "none" ? ` (${sandbox.engine})` : ""}`,
            sandbox.ok ? null : (sandbox.warnings || []).join(" ")
        );

    } catch (error) {

        return check("process sandbox", "warn", `could not be checked: ${error.message}`);
    }
}


/*
| The workspace and the registered projects kept apart from the runtime's
| code and its data home (agent/projects/SystemOverlap.js).
*/
function separationCheck(workspace, listProjects) {

    const allowed = SystemOverlap.overlapAllowed();
    const hint = "choose a folder outside them (-w <dir>, a separate PROJECTS_ROOT), or set ALLOW_SYSTEM_WORKSPACE=true to develop Structured AI with itself";

    const found = [];
    const overlap = SystemOverlap.systemOverlap(workspace);

    if (overlap) found.push(`the workspace ${SystemOverlap.describeOverlap(workspace, overlap)}`);

    let projects = [];

    try {
        projects = listProjects();
    } catch {
        projects = [];
    }

    for (const project of projects) {
        const hit = project && SystemOverlap.systemOverlap(project.rootPath);
        if (hit) found.push(`project ${project.name || project.id}: ${SystemOverlap.describeOverlap(project.rootPath, hit)}`);
    }

    if (found.length === 0) {
        return check("system separation", "ok", "the workspace and the projects are apart from the code and the data home");
    }

    return check(
        "system separation",
        allowed || !overlap ? "warn" : "fail",
        `${found.join("; ")}${allowed ? " (allowed by ALLOW_SYSTEM_WORKSPACE)" : ""}`,
        allowed ? null : hint
    );
}


/* The folder the server would work in: -w, WORKSPACE_ROOT, else the workspace's default project. */
function effectiveWorkspace(options, settings) {

    const chosen = options.workspace || settings.get("WORKSPACE_ROOT");

    return chosen ? path.resolve(chosen) : SystemOverlap.defaultWorkspace();
}


async function diagnose(options = {}) {

    const settings = Settings;
    const runner = options.runner || spawnSync;
    const host = options.host || "127.0.0.1";
    const port = Number(options.port) || 7777;
    const workspace = effectiveWorkspace(options, settings);

    const engines = (PACKAGE.engines && PACKAGE.engines.node) || ">=20";

    const dataHome = resolveDataHome();

    let projectsRoot = null;

    try {
        projectsRoot = require("../projects/ProjectClone").projectsRoot();
    } catch {
        projectsRoot = null;
    }

    const checks = [
        nodeCheck(engines),
        envFileCheck(),
        gitCheck(runner),
        ...prerequisiteChecks(),
        await portCheck(host, port, options.explicitPort !== false),
        layoutCheck(),
        writable("data home", dataHome, `make it writable for this user (chown -R $(whoami) ${dataHome}) or choose another STRUCTURED_AI_ROOT`),
        writable("workspace", workspace, `make it writable for this user or choose another STRUCTURED_AI_ROOT`),
        ...(projectsRoot ? [writable("projects root", projectsRoot, "make it writable or choose another STRUCTURED_AI_ROOT")] : []),
        separationCheck(workspace, options.listProjects || (() => require("../projects").registry().list())),
        secretFileCheck(dataHome),
        consoleTokenCheck(settings, host),
        await endpointCheck(settings, options.endpoint || {}),
        ...(await providerChecks(settings, options.endpoint || {})),
        ...resourceChecks(),
        sandboxCheck()
    ].filter(Boolean);

    return {
        ok: checks.every(item => item.status !== "fail"),
        host: os.hostname(),
        checks
    };
}


function formatReport(report) {

    const mark = { ok: "ok  ", warn: "warn", fail: "FAIL" };
    const width = Math.max(...report.checks.map(item => item.name.length));

    const lines = ["Structured AI doctor", ""];

    for (const item of report.checks) {

        lines.push(`  ${mark[item.status] || item.status}  ${item.name.padEnd(width)}  ${item.detail}`);

        if (item.hint && item.status !== "ok") {
            lines.push(`        ${" ".repeat(width)}  → ${item.hint}`);
        }
    }

    const failed = report.checks.filter(item => item.status === "fail").length;
    const warned = report.checks.filter(item => item.status === "warn").length;

    lines.push(
        "",
        failed > 0
            ? `${failed} problem(s) must be fixed before the console can run as configured.`
            : warned > 0
                ? `Ready, with ${warned} warning(s).`
                : "Ready."
    );

    return `${lines.join("\n")}\n`;
}


module.exports = {
    endpointCheck,
    diagnose,
    formatReport,
    portCheck,
    nodeCheck,
    separationCheck
};
