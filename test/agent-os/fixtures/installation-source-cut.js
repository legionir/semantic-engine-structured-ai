"use strict";

// Cooperating synthetic participants. Not a production maintenance mode or
// OS writer fence. These workers can only use the fixed fixture layout.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const repo = path.resolve(__dirname, "../../..");
const bindings = Object.freeze({ "prj-alpha-00112233": "alpha", "prj-beta-44556677": "beta" });
const [alpha, beta] = Object.keys(bindings);
const workspace = (tree, id) => path.join(tree, "roots", bindings[id]);
const home = tree => path.join(tree, "data");
const central = (tree, id) => path.join(home(tree), "projects", id, "project.json");
const floor = (tree, id) => path.join(workspace(tree, id), ".agent", "project.json");
const overrides = tree => path.join(home(tree), "settings-overrides.json");
const registry = tree => path.join(home(tree), "registry.json");
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));

function runWriter(top, role) {
    const tree = path.join(top, "source");
    assert.strictEqual(process.cwd(), top);
    assert.ok(process.send);
    assert.ok(Object.values(bindings).every(folder => fs.statSync(path.join(tree, "roots", folder)).isDirectory()));
    const settings = require(path.join(repo, "agent/config"));
    const profiles = require(path.join(repo, "agent/projects/WorkspaceProfile"));
    const projects = require(path.join(repo, "agent/projects")).registry();
    assert.equal(settings.get("STRUCTURED_AI_DATA_HOME"), home(tree));
    let phase = "open";
    let admitted = false;
    const lateAction = role === "settings" ? "late-settings-write" : "late-registry-and-profile-write";
    const workspaceProfile = value => profiles.saveProject({ version: "1", settings: { KEEP_RECENT_EXCHANGES: value } }, floor(tree, beta));
    const operations = {
        settings: () => {
            const before = readJson(central(tree, alpha)).settings.MAX_ITERATIONS;
            settings.set("MAX_ITERATIONS", 21);
            const split = [readJson(overrides(tree)).MAX_ITERATIONS, readJson(central(tree, alpha)).settings.MAX_ITERATIONS];
            return { before, split, mirrors: profiles.flushPendingProjectMirrors(), after: readJson(central(tree, alpha)).settings.MAX_ITERATIONS };
        },
        projects: () => {
            projects.update(beta, { name: "synthetic reviewed Beta" });
            workspaceProfile(8);
            return { workspaceValue: readJson(floor(tree, beta)).settings.KEEP_RECENT_EXCHANGES };
        }
    };
    assert.ok(Object.hasOwn(operations, role));
    process.on("message", action => {
        let result;
        if (action === "seed" && phase === "open" && !admitted) {
            assert.equal(role, "settings");
            for (const id of [alpha, beta]) projects.register({ id, rootPath: workspace(tree, id), autoStart: false });
            profiles.openProject(alpha);
            assert.equal(profiles.overlayFor(alpha).centralFile, central(tree, alpha));
            profiles.saveProject({ version: "1", settings: { MAX_ITERATIONS: 6, AGENT_VERBOSE: false, SYNTHETIC_FIELD: "omitted-profile" } }, floor(tree, alpha));
            settings.set("MAX_ITERATIONS", 12);
            assert.equal(profiles.flushPendingProjectMirrors(), 1);
            workspaceProfile(4);
            result = { state: "seeded" };
        } else if (action === "admit" && phase === "open" && !admitted) {
            admitted = true;
            result = { state: "admitted" };
        } else if (action === "close" && phase === "open" && admitted) {
            phase = "closed";
            result = { state: "drained", ...operations[role]() };
        } else if (action === lateAction && phase === "closed") {
            result = { state: "refused" };
        } else if (action === "stop" && phase === "closed") {
            process.disconnect();
            return;
        } else {
            throw new Error("Unexpected source fixture transition.");
        }
        process.send(result);
    });
}

function runProjection(top) {
    // The reader never opens the original source. Copied registry roots were
    // absolute, so compare fixed lexical bindings and open only the copy.
    const tree = path.join(top, "copy");
    assert.strictEqual(process.cwd(), tree);
    const records = readJson(registry(tree)).projects;
    assert.deepEqual(Object.keys(records).sort(), Object.keys(bindings).sort());
    for (const id of [alpha, beta]) {
        assert.equal(records[id].id, id);
        assert.equal(records[id].rootPath, workspace(path.join(top, "source"), id));
        assert.equal(fs.realpathSync(workspace(tree, id)), workspace(tree, id));
    }
    assert.equal(records[beta].name, "synthetic reviewed Beta");
    const { projectCapturedInstallation } = require(path.join(repo, "agent/os/InstallationBackupProjection"));
    // The fixture deliberately requires both selected workspace profiles.
    // Beta has no central profile: never treat a missing enrolled root as a
    // missing optional profile.
    process.stdout.write(projectCapturedInstallation(fs.readFileSync(overrides(tree)), [
        { sourceProjectId: alpha, workspaceProfile: fs.readFileSync(floor(tree, alpha)), centralProfile: fs.readFileSync(central(tree, alpha)) },
        { sourceProjectId: beta, workspaceProfile: fs.readFileSync(floor(tree, beta)), centralProfile: null }
    ]));
}

if (require.main === module) {
    const [role, top] = process.argv.slice(2);
    if (role === "projection") runProjection(top);
    else runWriter(top, role);
}

module.exports = { bindings, workspace, home, central, floor, overrides, registry, readJson };
