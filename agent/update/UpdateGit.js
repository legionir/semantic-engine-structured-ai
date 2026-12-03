"use strict";

/*
|--------------------------------------------------------------------------
| Self-update: what the repository says
|--------------------------------------------------------------------------
|
| Everything is asked of git itself, with the server's own credentials
| (a private repository works when `git fetch` works): no API token, and
| nothing changes in the checkout here.
|
|   channel "release"  the highest stable tag vX.Y.Z on the remote (a
|                      GitHub release is such a tag); HEAD is detached
|                      there on update
|   channel "branch"   the tip of a remote branch (main); that branch is
|                      moved there on update
|
| inspect() answers: the target, how far behind, the commits in between,
| and what would stop an update (blockers) or is worth knowing (warnings).
*/

const fs = require("fs");
const os = require("os");
const path = require("path");
const SafeGit = require("../tools/git/SafeGit");

const TIMEOUTS = Object.freeze({ fetchMs: 120000, gitMs: 30000 });
const LIMITS = Object.freeze({ minFreeBytes: 500 * 1024 * 1024 });
const STABLE_TAG = /^v?(\d+)\.(\d+)\.(\d+)$/;


/*
| SafeGit leaves the system configuration out, where Git for Windows keeps
| core.autocrlf=true: without it every CRLF checkout looks changed by hand.
| Normalizing line ends is right for both kinds of checkout there.
*/
function lineEnds() {

    return process.platform === "win32" ? ["-c", "core.autocrlf=true"] : [];
}


function git(install, args, { timeout = TIMEOUTS.gitMs, allowFail = false } = {}) {

    return new Promise((resolve, reject) => {
        /* the operator's own environment (credentials, ssh agent), hardened by SafeGit */
        SafeGit.execGit([...lineEnds(), ...args], {
            cwd: install,
            encoding: "utf8",
            timeout,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, LC_ALL: "C" }
        }, (error, stdout, stderr) => {
            if (error && !allowFail) {
                reject(Object.assign(new Error(gitMessage(install, args, error, stderr)), { stderr: String(stderr || "") }));
                return;
            }
            resolve({ ok: !error, code: error ? error.code : 0, stdout: String(stdout || "").trim(), stderr: String(stderr || "").trim() });
        });
    });
}


function gitMessage(install, args, error, stderr) {

    const text = String(stderr || error.message || "").trim().split("\n").filter(Boolean).slice(-3).join(" ");

    if (/dubious ownership/i.test(text)) {
        return `git refuses ${install}: it belongs to another user. Give it to the user the console runs as: sudo chown -R ${safeUser()}: ${install}`;
    }

    if (error.killed) return `git ${args[0]} took too long`;

    return `git ${args[0]} failed: ${text || error.message}`.slice(0, 400);
}


function parseTag(name) {

    const match = STABLE_TAG.exec(name);

    return match ? { name, parts: match.slice(1, 4).map(Number) } : null;
}


function newer(a, b) {

    for (let index = 0; index < 3; index++) {
        if (a.parts[index] !== b.parts[index]) return a.parts[index] > b.parts[index];
    }

    return false;
}


/* the highest stable vX.Y.Z of `git ls-remote --tags` output, or null */
function latestTag(listing) {

    let best = null;

    for (const line of String(listing || "").split("\n")) {
        const ref = line.split("\t")[1] || "";
        const tag = ref.startsWith("refs/tags/") ? parseTag(ref.slice("refs/tags/".length)) : null;
        if (tag && (!best || newer(tag, best))) best = tag;
    }

    return best ? best.name : null;
}


/* ">=20", ">=20.11.1": the minimum it names, compared with this Node */
function nodeSatisfies(range, version = process.versions.node) {

    const match = /^\s*>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(String(range || ""));

    if (!match) return true;

    const want = match.slice(1, 4).map(part => Number(part || 0));
    const have = String(version).split(".").map(Number);

    for (let index = 0; index < 3; index++) {
        if ((have[index] || 0) !== want[index]) return (have[index] || 0) > want[index];
    }

    return true;
}


/* "owner/repo" of a GitHub remote, or null */
function githubRepo(url) {

    const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || ""));

    return match ? `${match[1]}/${match[2]}` : null;
}


function writable(target) {

    try {
        fs.accessSync(target, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
}


function freeBytes(target) {

    try {
        const stats = fs.statfsSync(target);
        return Number(stats.bavail) * Number(stats.bsize);
    } catch {
        /* older Node or an odd filesystem: not checked */
        return Infinity;
    }
}


function readVersion(install) {

    try {
        return JSON.parse(fs.readFileSync(path.join(install, "package.json"), "utf8")).version || null;
    } catch {
        return null; /* no package.json: shown without a version */
    }
}


/* the version a checkout is at, read once when the server starts */
async function current(install) {

    const head = await git(install, ["rev-parse", "HEAD"], { allowFail: true });
    const branch = await git(install, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
    const described = await git(install, ["describe", "--tags", "--always", "--dirty=-modified"], { allowFail: true });
    const version = readVersion(install);

    return {
        version,
        commit: head.ok ? head.stdout : null,
        branch: branch.ok && branch.stdout ? branch.stdout : null,
        describe: described.ok ? described.stdout : null
    };
}


/* fetches the target and resolves it to a commit: { ref, commit } or { ref: null } */
async function fetchTarget(install, { channel, remote, branch }) {

    if (channel === "branch") {
        const tracking = `refs/remotes/${remote}/${branch}`;
        await git(install, ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:${tracking}`], { timeout: TIMEOUTS.fetchMs });
        return { ref: branch, commit: (await git(install, ["rev-parse", `${tracking}^{commit}`])).stdout };
    }

    const listing = await git(install, ["ls-remote", "--tags", "--refs", remote], { timeout: TIMEOUTS.fetchMs });
    const tag = latestTag(listing.stdout);

    if (!tag) return { ref: null, commit: null };

    await git(install, ["fetch", "--quiet", "--no-tags", remote, `+refs/tags/${tag}:refs/tags/${tag}`], { timeout: TIMEOUTS.fetchMs });

    return { ref: tag, commit: (await git(install, ["rev-parse", `${tag}^{commit}`])).stdout };
}


async function isAncestor(install, older, newer_) {

    return (await git(install, ["merge-base", "--is-ancestor", older, newer_], { allowFail: true })).ok;
}


async function packageAt(install, commit) {

    return await jsonAt(install, commit, "package.json") || {};
}


/* tracked files changed in the checkout (untracked ones are left alone) */
async function changedFiles(install) {

    const diff = await git(install, ["diff", "--name-only", "HEAD", "--"]);

    return diff.stdout.split("\n").map(line => line.trim()).filter(Boolean);
}


async function jsonAt(install, commit, file) {

    const shown = await git(install, ["show", `${commit}:${file}`], { allowFail: true });

    try {
        return shown.ok ? JSON.parse(shown.stdout) : null;
    } catch {
        return null;
    }
}


/* what npm ci installs, without the project's own name and version */
async function dependencyKey(install, commit) {

    const manifest = await jsonAt(install, commit, "package.json") || {};
    const lock = await jsonAt(install, commit, "package-lock.json");
    const packages = lock && lock.packages ? { ...lock.packages } : lock;

    if (packages && packages[""]) {
        const { name: _name, version: _version, ...root } = packages[""];
        packages[""] = root;
    }

    return JSON.stringify([
        manifest.dependencies, manifest.optionalDependencies, manifest.devDependencies, manifest.overrides, manifest.scripts?.install, manifest.scripts?.postinstall, packages
    ]);
}


/* the dependencies differ between two commits: npm ci is needed (a version bump alone is not) */
async function dependenciesChanged(install, from, to) {

    return await dependencyKey(install, from) !== await dependencyKey(install, to);
}


/* what stops a switch from HEAD to `target` (blockers), common to update and rollback */
async function switchBlockers(install, { target, needsModules }) {

    const blockers = [];
    const changed = await changedFiles(install);

    if (changed.length > 0) {
        blockers.push({
            code: "modified",
            message: `${changed.length} file(s) of the installation were changed by hand: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? " …" : ""}`,
            hint: `Undo or keep them first (git stash), in ${install}.`
        });
    }

    for (const folder of [install, path.join(install, ".git"), ...(needsModules ? [path.join(install, "node_modules")] : [])]) {
        if (fs.existsSync(folder) && !writable(folder)) {
            blockers.push({
                code: "not_writable",
                message: `The server cannot write ${folder}.`,
                hint: `Give the installation to the user the server runs as: sudo chown -R ${safeUser()}: ${install}`
            });
            break;
        }
    }

    if (needsModules && freeBytes(install) < LIMITS.minFreeBytes) {
        blockers.push({ code: "disk", message: "Less than 500 MB is free beside the installation; the new dependencies need room.", hint: "Free some disk space." });
    }

    const wanted = (await packageAt(install, target)).engines?.node;

    if (wanted && !nodeSatisfies(wanted)) {
        blockers.push({ code: "node", message: `The new version needs Node.js ${wanted}; this server runs ${process.version}.`, hint: "Install a newer Node.js first." });
    }

    return blockers;
}


function safeUser() {

    try {
        return os.userInfo().username;
    } catch {
        return "<server user>";
    }
}


/* the commits between HEAD and the target, newest first */
async function commitsBetween(install, from, to, max = 50) {

    const log = await git(install, ["log", `--max-count=${max}`, "--format=%H%x09%s", `${from}..${to}`], { allowFail: true });
    const count = await git(install, ["rev-list", "--count", `${from}..${to}`], { allowFail: true });

    return {
        total: count.ok ? Number(count.stdout) || 0 : 0,
        commits: log.ok ? log.stdout.split("\n").filter(Boolean).map(line => {
            const [sha, ...subject] = line.split("\t");
            return { sha, subject: subject.join("\t") };
        }) : []
    };
}


module.exports = {
    TIMEOUTS,
    changedFiles,
    commitsBetween,
    current,
    dependenciesChanged,
    fetchTarget,
    git,
    githubRepo,
    isAncestor,
    latestTag,
    nodeSatisfies,
    packageAt,
    switchBlockers
};
