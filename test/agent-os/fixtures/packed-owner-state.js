"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");

function checkPackedOwnerState({ distribution, root, cwd, env }) {
    if (process.platform !== "linux") return;
    const desktop = require(path.join(distribution, "agent/os/OwnerDesktop"));
    const notes = require(path.join(distribution, "agent/os/Notes"));
    const cli = path.join(distribution, "bin/agent-os-owner-backup.js");
    const [home, catalog, target] = ["private owner home", "private Notes", "private restored homes"].map(name => path.join(root, name));
    for (const dir of [home, catalog, target]) fs.mkdirSync(dir, { mode: 0o700 });
    const layout = { spaces: ["space-1"], selected: "space-1", windows: [], pins: ["built-in:files"] };
    const savedLayout = desktop.save({ revision: 0, restoreOnSignIn: true, layout }, desktop.atDataHome(home));
    const savedNote = notes.save(catalog, { revision: 0, text: "Packed encrypted restore fixture café" });
    const file = path.join(root, "paired.agent-os-owner-state.aosenc");
    const key = randomBytes(32);
    try {
        const command = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, "--key-stdin"],
            { input: key, env, cwd, encoding: "utf8", timeout: 8000 }));
        const exported = command("export-state", home, catalog, file);
        const verified = command("verify-state", file);
        assert.deepEqual(verified, exported);
        assert.ok(!fs.readFileSync(file).includes(savedNote.text));
        const restored = command("restore-state", target, file, "--expect-sha256", verified.checksum);
        assert.deepEqual(notes.read(restored.catalogDirectory), savedNote);
        assert.deepEqual(desktop.read(desktop.atDataHome(restored.dataHome)), { ...savedLayout, restoreOnSignIn: false });
        assert.deepEqual(fs.readdirSync(restored.catalogDirectory), ["notes.json"]);
        assert.deepEqual(desktop.read(desktop.atDataHome(home)), savedLayout);
        console.log("Packed encrypted owner Notes/layout export, verification and paired restore passed.");
    } finally { key.fill(0); }
}

module.exports = { checkPackedOwnerState };
