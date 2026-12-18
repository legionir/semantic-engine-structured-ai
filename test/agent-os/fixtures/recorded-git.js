"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { bootApp } = require("../../../ci/visual/harness");

const token = "synthetic-git-handoff-admin";
const limited = "synthetic-git-handoff-reader";
const a = "prj-git-logbook", b = "prj-git-calendar", plain = "prj-git-plain", nested = "prj-git-nested";
const sameRun = "run-both-projects", secondRun = "run-older-logbook", unfinished = "run-not-yet-recorded";
const recorded = "&recordedOnly=1";

const git = (root, ...args) => execFileSync("git", ["-c", "user.name=Synthetic", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: root, encoding: "utf8", timeout: 8000 });

async function seed(base, id, name, folder) {
    const result = await fetch(`${base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id, name, folder, createIfMissing: true, autoStart: false }) });
    assert.equal(result.status, 201);
    return (await result.json()).project.rootPath;
}

async function seedGit(root, marker, extra) {
    const snapshots = require("../../../agent/runtime/RunSnapshots");
    git(root, "init", "-q", "--initial-branch=fixture-branch");
    const file = path.join(root, "shared.txt");
    fs.writeFileSync(file, "Base fixture\n");
    git(root, "add", "shared.txt");
    git(root, "commit", "-qm", "Record base fixture");
    await snapshots.capture(root, sameRun, "before");
    fs.writeFileSync(file, `Recorded ${marker} change\n`);
    await snapshots.capture(root, sameRun, "after");
    if (extra) {
        await snapshots.capture(root, secondRun, "before");
        fs.writeFileSync(file, "Second recorded Logbook change\n");
        await snapshots.capture(root, secondRun, "after");
        await snapshots.capture(root, unfinished, "before");
    }
    fs.writeFileSync(file, `Unrecorded live ${marker} text\n`);
}

async function recordedFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-git-handoff-"));
    let app;
    async function close() {
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    try {
        app = await bootApp(token, { seedDataHome() {
            process.env.STRUCTURED_AI_ROOT = path.join(root, "app");
            process.env.PROJECTS_ROOT = path.join(root, "projects");
            process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [limited]: { allowedProjects: [a], permissions: ["project:read"] } });
        } });
        const first = await seed(app.base, a, "Logbook", "logbook");
        const other = await seed(app.base, b, "Calendar", "calendar");
        const noGit = await seed(app.base, plain, "No repository", "no-repo");
        const subfolder = path.join(first, "nested");
        fs.mkdirSync(subfolder);
        require("../../../agent/projects").registry().register({ id: nested, name: "Nested project", rootPath: subfolder });
        await seedGit(first, "Logbook", true);
        await seedGit(other, "Calendar", false);
        return { app, first, other, noGit, close };
    } catch (error) {
        await close();
        throw error;
    }
}

function repositoryState(root) {
    return [git(root, "count-objects", "-v"), git(root, "show-ref"), fs.readFileSync(path.join(root, "shared.txt"), "utf8")];
}

module.exports = { recordedFixture, repositoryState, token, limited, a, b, plain, nested, sameRun, secondRun, unfinished, recorded };
