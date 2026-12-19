"use strict";

// Manual OPS-703 acceptance fixture for a disposable Windows 11 VM. This is
// not an installer for a service and does not run npm lifecycle scripts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline/promises");

const repo = path.resolve(__dirname, "..");
const evidenceLimits = Object.freeze({ archive: 32 * 1024 * 1024, commandMs: 120_000 });
const strictHex = (value, size) => typeof value === "string" && value.length === size && /^[a-f0-9]+$/.test(value);

function reviewedArchive(archive, sha, expected) {
    assert.ok(strictHex(sha, 40) && strictHex(expected, 64), "Pass the full verified source and archive SHA values.");
    const info = fs.lstatSync(archive);
    assert.ok(info.isFile() && info.size > 0 && info.size <= evidenceLimits.archive, "Select a bounded regular archive.");
    const fd = fs.openSync(archive, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd);
        assert.ok(opened.isFile() && opened.size === info.size, "The reviewed archive changed before reading.");
        const bytes = Buffer.alloc(opened.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const read = fs.readSync(fd, bytes, length, bytes.length - length, length);
            if (!read) break;
            length += read;
        }
        const captured = bytes.subarray(0, length);
        assert.ok(length === info.size && createHash("sha256").update(captured).digest("hex") === expected, "The archive does not match the reviewed bytes.");
        return captured;
    } finally { fs.closeSync(fd); }
}

function dependencyVersions(dependencies) {
    if (!dependencies) return {};
    return Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) => {
        assert.match(name, /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/);
        assert.match(item.version ?? "", /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?$/);
        return [name, { version: item.version, dependencies: dependencyVersions(item.dependencies) }];
    }));
}

function windowsShimArguments(fullPath) {
    // cmd.exe is used only to verify npm's actual .cmd shim. No caller
    // filename, flag, archive path, or test content enters the command.
    assert.ok(typeof fullPath === "string" && /^[A-Za-z]:\\/.test(fullPath) && !/[\x00-\x1f"%&|^!<>()]/.test(fullPath) &&
        path.win32.basename(fullPath) === "agent.cmd", "The private shim path must be an ordinary absolute drive path.");
    return ["/d", "/v:off", "/s", "/c", `""${fullPath}" --version"`];
}

async function confirmIsolation() {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
        const answer = await prompt.question("Public dependency reads are finished. Disconnect external networking for this disposable guest, keeping loopback, then type ISOLATED: ",
            { signal: AbortSignal.timeout(600_000) });
        assert.equal(answer, "ISOLATED", "The operator did not confirm guest isolation. Installed code was not run.");
    } finally { prompt.close(); }
}

async function runWindows(archive, expectedSha, expectedArchive) {
    assert.equal(process.platform, "win32", "Run this check in the designated native Windows VM, not WSL.");
    assert.ok(process.stdin.isTTY, "An operator must be present to disconnect guest egress before running installed code.");
    assert.equal(process.versions.node.split(".")[0], "22", "Use the reviewed Node 22 Windows installer.");
    const git = (...args) => execFileSync("git.exe", args, { cwd: repo, encoding: "utf8", windowsHide: true, timeout: evidenceLimits.commandMs }).trim();
    assert.equal(git("rev-parse", "HEAD"), expectedSha, "Unexpected source checkout.");
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Run from a clean source checkout.");
    const bytes = reviewedArchive(path.resolve(archive), expectedSha, expectedArchive);
    const windows = process.env.SystemRoot || process.env.WINDIR;
    assert.ok(windows && path.isAbsolute(windows), "Windows system directory was not resolved.");
    const system = path.join(windows, "System32");
    const nodeHome = path.dirname(process.execPath);
    const npm = path.join(nodeHome, "node_modules", "npm", "bin", "npm-cli.js");
    assert.ok(fs.statSync(npm).isFile(), "Use Node from the Windows installer with bundled npm.");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-prefix-"));
    try {
        const fixture = path.join(root, "isolated workspace caf\u00e9 \u6771\u4eac");
        const prefix = path.join(root, "isolated prefix caf\u00e9 \u6771\u4eac");
        const archiveCopy = path.join(root, "reviewed.tgz");
        const cache = path.join(root, "npm-cache");
        const userConfig = path.join(root, "user.npmrc");
        const globalConfig = path.join(root, "global.npmrc");
        const shell = path.join(system, "cmd.exe");
        for (const folder of [fixture, prefix, cache]) fs.mkdirSync(folder);
        for (const [file, contents] of [[archiveCopy, bytes], [userConfig, ""], [globalConfig, ""]]) fs.writeFileSync(file, contents, { flag: "wx" });
        const env = { SystemRoot: windows, WINDIR: windows, COMSPEC: shell, PATH: [nodeHome, system].join(";"),
            PATHEXT: ".COM;.EXE;.BAT;.CMD", NoDefaultCurrentDirectoryInExePath: "1", USERPROFILE: root, HOME: root,
            APPDATA: root, LOCALAPPDATA: root, TEMP: fixture, TMP: fixture, AGENT_ENV_FILE: "none" };
        const child = { cwd: fixture, env, encoding: "utf8", windowsHide: true, timeout: evidenceLimits.commandMs };
        const common = ["--userconfig", userConfig, "--globalconfig", globalConfig, "--cache", cache, "--no-audit", "--no-fund", "--no-update-notifier"];
        execFileSync(process.execPath, [npm, "install", "--global", "--prefix", prefix, "--registry", "https://registry.npmjs.org/",
            "--ignore-scripts", "--omit=dev", "--fetch-retries=0", "--fetch-timeout=10000", ...common, archiveCopy], child);
        const tree = JSON.parse(execFileSync(process.execPath, [npm, "ls", "--global", "--prefix", prefix, "--all", "--json", ...common], child));
        await confirmIsolation();
        const distribution = path.join(prefix, "node_modules", "structured-ai");
        const installed = JSON.parse(fs.readFileSync(path.join(distribution, "package.json"), "utf8"));
        const expected = require("../package.json");
        assert.equal(installed.name, expected.name);
        assert.equal(installed.version, expected.version);
        assert.equal(installed.private, true);
        assert.equal(installed.bin.agent, "bin/agent.js");
        const shim = path.join(prefix, "agent.cmd");
        assert.ok(fs.lstatSync(shim).isFile(), "The npm-generated legacy agent.cmd is missing.");
        const version = execFileSync(shell, windowsShimArguments(shim), { ...child, windowsVerbatimArguments: true }).trim();
        assert.equal(version, expected.version, "The actual npm-generated Windows shim did not report the expected version.");
        const output = execFileSync(process.execPath, [path.join(repo, "test", "agent-os", "headless.test.js"), distribution], child);
        assert.match(output, /1\/1 headless restart/);
        assert.equal(git("rev-parse", "HEAD"), expectedSha);
        assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
        return { schemaVersion: 1, testedSha: expectedSha, archiveSha256: expectedArchive, platform: process.platform, arch: process.arch,
            osRelease: os.release(), node: process.version, resolution: "public-registry-bare-tarball", cliVersion: version,
            runtimeNetwork: "guest-external-network-disconnected-operator-attested", installedTree: dependencyVersions(tree.dependencies),
            passed: ["reviewed-audit-digest-matches", "fresh-global-prefix", "actual-legacy-windows-shim-version", "installed-code-loopback-core-restart"],
            notExercised: ["native-dependency-scripts", "service-management", "windows-reboot", "agent-os-package-name", "publication"] };
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
}

async function main() {
    const [archive, sha, digest, ...extra] = process.argv.slice(2);
    assert.ok(archive && sha && digest && extra.length === 0, "Usage: node ci/agent-os-windows-prefix.js REVIEWED_TARBALL SOURCE_SHA ARCHIVE_SHA256");
    console.log(JSON.stringify(await runWindows(archive, sha, digest), null, 2));
}

if (require.main === module) main().catch(() => {
    // npm/child errors can include host paths or local configuration.
    console.error("Windows private-prefix fixture did not complete. No pass was recorded. Check the exact candidate, Windows Node/npm setup, and registry-only access.");
    process.exitCode = 1;
});

module.exports = { reviewedArchive, windowsShimArguments, dependencyVersions };
