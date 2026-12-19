"use strict";

// Explicit synthetic operator registration, not a product command. This
// never restores archived registry records, permissions or root names.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const [distribution, raw] = process.argv.slice(2);
const layout = JSON.parse(raw);
assert.equal(layout.schemaVersion, 1);
assert.equal(layout.dataHome, process.env.STRUCTURED_AI_DATA_HOME);
assert.equal(layout.managedProjectsRoot, process.env.PROJECTS_ROOT);
const { registry, createProjectContext } = require(path.join(distribution, "agent/projects"));
const store = registry();
assert.deepEqual(store.list(), []);
for (const item of layout.projects) {
    assert.equal(fs.realpathSync(item.root), item.root);
    assert.deepEqual(fs.readdirSync(item.root), []);
    assert.equal(fs.realpathSync(item.profile), item.profile);
    const record = store.register({ id: item.projectId, name: "Restored fixture only", rootPath: item.root, autoStart: false,
        permissions: { read: true, terminal: false, git: false, write: false } });
    assert.equal(path.join(createProjectContext(record).dataRoot, "project.json"), item.profile);
}
console.log(JSON.stringify(layout.projects.map(({ projectId }) => projectId)));
