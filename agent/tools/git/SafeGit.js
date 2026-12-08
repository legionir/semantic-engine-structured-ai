"use strict";

/*
|--------------------------------------------------------------------------
| SafeGit — every git process the agent starts on the host
|--------------------------------------------------------------------------
|
| Git reads configuration from the repository itself (.git/config) and
| some of it runs programs: core.fsmonitor on every status, hooks on
| commit/checkout/merge, diff.external and textconv drivers on diff/log.
| The model can reach that configuration (a cloned repository, a file
| tool through a symlink, a sandboxed command), and these git processes
| run outside the sandbox, after every turn, without approval.
|
| So no module spawns "git" directly; they all go through here
| (audit-remediation plan S2), and each process gets:
|
|   -c core.fsmonitor=false        no program on status/diff
|   -c core.hooksPath=<empty dir>  no repository hook, unless the
|                                  operator sets GIT_RUN_REPO_HOOKS
|   -c protocol.ext.allow=never    no "ext::" remote helper commands
|   --no-ext-diff --no-textconv    on diff, log and show
|   GIT_TERMINAL_PROMPT=0          never block on a credential prompt
|   GIT_CONFIG_NOSYSTEM=1          no system-wide config
|
| On top of that, every key of the repository's LOCAL configuration
| (with its includes) that names a program is overridden for the call:
| filter drivers (clean/smudge/process, as .gitattributes would apply
| them), merge drivers, ssh/askpass/pager/editor/gpg programs, remote
| upload/receive-pack and local credential helpers (the operator's
| global helpers are put back). Reading the configuration runs nothing.
| git-lfs and git-crypt filters with their standard commands, and the
| filters named in GIT_TRUSTED_FILTERS, are kept. The user's
| global configuration is theirs and is left alone.
*/

const { execFile, execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const settings = require("../../config");
const childEnvironment = require("../process/ChildEnvironment");


const DIFF_COMMANDS = new Set(["diff", "log", "show"]);

/* local keys that make git start a program, and what each becomes */
const EXECUTING_KEYS = [
    { pattern: /^filter\..+\.(clean|smudge|process)$/, keep: isTrustedFilter },
    { pattern: /^merge\..+\.driver$/ },
    { pattern: /^diff\..+\.(command|textconv)$/, keep: isTrustedFilter },
    { pattern: /^diff\.external$/ },
    { pattern: /^core\.(sshcommand|askpass|pager|editor|alternaterefscommand|gitproxy)$/ },
    { pattern: /^sequence\.editor$/ },
    { pattern: /^gpg\.(.+\.)?program$/ },
    { pattern: /^remote\..+\.uploadpack$/, value: "git-upload-pack" },
    { pattern: /^remote\..+\.receivepack$/, value: "git-receive-pack" },
    { pattern: /^uploadpack\.packobjectshook$/ }
];

const CREDENTIAL_HELPER = /^credential\.(.+\.)?helper$/;

/* git-lfs and git-crypt with their standard commands, and the filter
   names the operator trusts (GIT_TRUSTED_FILTERS), keep working: their
   clean filter is what keeps large or encrypted files out of commits */
function isTrustedFilter(key, value) {

    const name = key.replace(/^(filter|diff)\./, "").replace(/\.[^.]+$/, "");

    if (trustedFilterNames().includes(name)) {
        return true;
    }

    const command = String(value).trim();

    return (
        /^filter\.lfs\./.test(key) &&
        /^git-lfs (clean -- %f|smudge -- %f|filter-process)$/.test(command)
    ) || (
        /^(filter|diff)\.git-crypt\./.test(key) &&
        /^"?([A-Za-z]:)?[\w/\\. -]*git-crypt(\.exe)?"? (clean|smudge|diff)( --key-name [\w-]+)?$/.test(command)
    );
}


function trustedFilterNames() {
    try {
        return String(settings.get("GIT_TRUSTED_FILTERS") || "")
            .split(",")
            .map(item => item.trim().toLowerCase())
            .filter(Boolean);
    } catch {
        return [];
    }
}


let emptyHooksDirectory = null;


/* one private empty directory per process; git finds no hook in it */
function hooksDirectory() {

    if (emptyHooksDirectory && fs.existsSync(emptyHooksDirectory)) {
        return emptyHooksDirectory;
    }

    emptyHooksDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "structured-ai-nohooks-"));

    return emptyHooksDirectory;
}


function repositoryHooksAllowed(options) {

    if (options && typeof options.repoHooks === "boolean") {
        return options.repoHooks;
    }

    try {
        return settings.get("GIT_RUN_REPO_HOOKS") === true;
    } catch {
        return false;
    }
}


function configCall(cwd, scope, extraArgs) {

    return [
        "git",
        ["config", scope, "--includes", "--null", ...extraArgs],
        {
            cwd: cwd || process.cwd(),
            env: gitEnvironment(),
            encoding: "utf8",
            timeout: 5000,
            windowsHide: true,
            stdio: ["ignore", "pipe", "ignore"]
        }
    ];
}


function configPairs(output) {

    return String(output || "")
        .split("\0")
        .filter(Boolean)
        .map(record => {
            const at = record.indexOf("\n");
            return at < 0 ? [record, ""] : [record.slice(0, at), record.slice(at + 1)];
        });
}


/* key/value pairs of one configuration scope, includes resolved */
function readConfig(cwd, scope, extraArgs = []) {

    try {
        return configPairs(execFileSync(...configCall(cwd, scope, extraArgs)));
    } catch {
        /* not a repository, or no such scope: nothing to override */
        return [];
    }
}


/*
| The same read without blocking the event loop. execGit runs inside the
| server, beside other runs and the console's streams: a synchronous read
| froze all of them for as long as git took, so concurrent runs, parallel
| tools and open event streams queued behind every git call (seen with a
| slow git in the nightly suite).
*/
function readConfigAsync(cwd, scope, extraArgs = []) {

    return new Promise(resolve => {
        try {
            execFile(...configCall(cwd, scope, extraArgs), (error, stdout) => resolve(error ? [] : configPairs(stdout)));
        } catch {
            resolve([]);
        }
    });
}


/* -c pairs that neutralize the programs the local configuration names */
function localOverrides(cwd) {
    return overridesFrom(readConfig(cwd, "--local", ["--list"]), () => readConfig(cwd, "--global", ["--list"]));
}


async function localOverridesAsync(cwd) {

    const local = await readConfigAsync(cwd, "--local", ["--list"]);
    const global = local.some(([key]) => CREDENTIAL_HELPER.test(key.toLowerCase()))
        ? await readConfigAsync(cwd, "--global", ["--list"])
        : [];

    return overridesFrom(local, () => global);
}


function overridesFrom(localPairs, globalPairs) {

    const args = [];
    const seen = new Set();
    let credentials = false;

    for (const [key, value] of localPairs) {

        const lower = key.toLowerCase();

        if (CREDENTIAL_HELPER.test(lower)) {
            credentials = true;
            continue;
        }

        const rule = EXECUTING_KEYS.find(item => item.pattern.test(lower));

        if (!rule || seen.has(key) || (rule.keep && rule.keep(lower, value))) {
            continue;
        }

        seen.add(key);
        args.push("-c", `${key}=${rule.value || ""}`);
    }

    if (credentials) {

        /* an empty value clears the helper list; the operator's global
           helpers are added back after it */
        args.push("-c", "credential.helper=");

        for (const [key, value] of globalPairs()) {
            if (key.toLowerCase() === "credential.helper" && value) {
                args.push("-c", `credential.helper=${value}`);
            }
        }
    }

    return args;
}


/* the -c pairs placed before the subcommand; `overrides` is the local
   configuration's list when the caller already read it */
function configArgs(options = {}, overrides = null) {

    const hooks = repositoryHooksAllowed(options);

    const args = [
        "-c", "core.fsmonitor=false",
        "-c", "protocol.ext.allow=never",
        ...(options.localConfig === false ? [] : overrides || localOverrides(options.cwd))
    ];

    if (!hooks) {
        args.push("-c", `core.hooksPath=${hooksDirectory()}`);
    }

    return args;
}


/* index of the subcommand in argv (after any leading -c/-C pairs) */
function subcommandIndex(argv) {

    let index = 0;

    while (index < argv.length) {

        const item = argv[index];

        if (item === "-c" || item === "-C") {
            index += 2;
            continue;
        }

        if (typeof item === "string" && item.startsWith("-")) {
            index += 1;
            continue;
        }

        return index;
    }

    return -1;
}


/* the full argv with the hardening applied */
function hardenedArgs(argv, options = {}, overrides = null) {

    const list = Array.isArray(argv) ? argv.map(String) : [];
    const at = subcommandIndex(list);

    if (at >= 0 && DIFF_COMMANDS.has(list[at])) {
        list.splice(at + 1, 0, "--no-ext-diff", "--no-textconv");
    }

    return [...configArgs(options, overrides), ...list];
}


async function hardenedArgsAsync(argv, options = {}) {

    const overrides = options.localConfig === false ? [] : await localOverridesAsync(options.cwd);

    return hardenedArgs(argv, options, overrides);
}


/* the environment every git child gets, on top of the filtered one */
function gitEnvironment(extra = {}) {

    return childEnvironment.build({
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        ...extra
    });
}


function withEnvironment(options = {}) {

    const { env, extraEnv, repoHooks, gitCommand, localConfig, ...rest } = options;

    /* a caller that built a full environment keeps it, with the two git
       safety variables forced on; otherwise the filtered one plus extras */
    const environment =
        env
            ? { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" }
            : gitEnvironment(extraEnv || {});

    return { ...rest, env: environment, windowsHide: true };
}


function command(options = {}) {
    return options.gitCommand || "git";
}


/*
| child_process.execFile with git and the hardening. The local configuration
| is read without blocking, so the git process starts a moment later: the
| call returns a promise of the child (for a caller that writes its stdin),
| and the callback gets the result exactly as execFile gives it.
*/
function execGit(argv, options = {}, callback) {

    const failed = error => {
        if (typeof callback === "function") callback(error, "", "");
        return null;
    };

    return hardenedArgsAsync(argv, options).then(args => {
        try {
            return execFile(command(options), args, withEnvironment(options), callback);
        } catch (error) {
            return failed(error);
        }
    }, failed);
}


/* execGit as a promise of { stdout, stderr }; a failure rejects with the
   execFile error, carrying stdout and stderr */
function runGit(argv, options = {}, { input = null } = {}) {

    return new Promise((resolve, reject) => {

        execGit(argv, options, (error, stdout, stderr) => {
            if (error) {
                reject(Object.assign(error, { stdout, stderr }));
                return;
            }
            resolve({ stdout, stderr });
        }).then(child => {
            if (child && input !== null) child.stdin.end(input);
        });
    });
}


function spawnGit(argv, options = {}) {
    return spawn(command(options), hardenedArgs(argv, options), withEnvironment(options));
}


module.exports = {
    execGit,
    runGit,
    spawnGit,
    hardenedArgs,
    _internal: {
        configArgs,
        localOverrides,
        localOverridesAsync,
        subcommandIndex,
        hooksDirectory
    }
};
