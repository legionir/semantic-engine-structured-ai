"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const repo = process.argv[2] ? fs.realpathSync(process.argv[2]) : path.resolve(__dirname, "../..");
const { KIND, planFreshRestore, beginFreshRestoreReview, beginFreshRestoreArchiveReview } = require(path.join(repo, "agent/os/InstallationRestorePlan"));
const { projectRootHash } = require(path.join(repo, "agent/projects/ProjectRegistry"));
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const hashBytes = bytes => createHash("sha256").update(bytes).digest("hex");
const wire = payload => Buffer.from(`${JSON.stringify({ sha256: hash(payload), payload })}\n`);
const member = (kind, data) => ({ version: 1, kind, data, sha256: hash(data) });
const project = (sourceProjectId, iterations) => member("project-tunings", {
    sourceProjectId, profileVersion: "1", settings: { MAX_ITERATIONS: iterations, AGENT_VERBOSE: false }
});
const oldA = "prj-old-alpha-00112233", oldB = "prj-old-beta-00445566";
const fresh = (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-planning-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 2 }));
    const workspaceRoot = path.join(root, "workspaces");
    fs.mkdirSync(workspaceRoot, {mode: 0o700});
    const map = ["alpha", "beta"].map((folder, index) => {
        const directory = path.join(workspaceRoot, folder);
        fs.mkdirSync(directory, {mode: 0o700});
        return { sourceProjectId: [oldA, oldB][index], destinationFolder: folder,
            destinationProjectId: `prj-${folder}-${projectRootHash(directory)}` };
    });
    const payload = { version: 1, kind: KIND, components: [member("core-tunings", {MAX_RUN_MS: 4500, MAX_ITERATIONS: 21}), project(oldA, 11), project(oldB, 12)] };
    const plan = (value = payload, mapping = map, reviewed = hash(value)) => planFreshRestore(value, reviewed, root, mapping);
    return { root, workspaceRoot, map, payload, plan };
};

test("read-only plan admits only approved typed members at exact distinct fresh destinations", { skip: process.platform !== "linux" }, t => {
    const { root, workspaceRoot, map, payload, plan } = fresh(t);
    const preview = plan(undefined, [...map].reverse());
    const review = beginFreshRestoreReview(payload, hash(payload), root, map);
    t.after(review.close);
    const { recheck } = review;
    assert.deepEqual(review.plan, preview);
    assert.deepEqual(preview.core, { MAX_RUN_MS: 4500, MAX_ITERATIONS: 21 });
    assert.equal(preview.workspaces.length, 2);
    assert.deepEqual(preview.workspaces.map(row => [row.sourceProjectId, row.destinationProjectId, row.settings.MAX_ITERATIONS]),
        [[oldA, map[0].destinationProjectId, 11], [oldB, map[1].destinationProjectId, 12]]);
    assert.ok(preview.workspaces.every(row => row.identity && !Object.hasOwn(row, "permissions")));
    assert.deepEqual(fs.readdirSync(root), ["workspaces"]);
    assert.deepEqual(fs.readdirSync(path.join(workspaceRoot, "alpha")), []);
    assert.deepEqual(fs.readdirSync(path.join(workspaceRoot, "beta")), []);
    assert.deepEqual(recheck(), preview, "mapping order does not change the reviewed destination plan");
    fs.rmdirSync(path.join(workspaceRoot, "beta"));
    fs.mkdirSync(path.join(workspaceRoot, "beta"), {mode: 0o700});
    assert.throws(recheck, { code: "OS_INSTALL_RESTORE_TARGET_CHANGED" });
    review.close();
    assert.throws(recheck, { code: "OS_INSTALL_RESTORE_TARGET_CHANGED" });
});

test("approved bytes cannot introduce credentials, free-form data, grant records or undeclared components", { skip: process.platform !== "linux" }, t => {
    const { root, payload, plan } = fresh(t);
    for (const alter of [
        copy => { copy.components[0].data.AGENT_API_KEY = "synthetic excluded value"; },
        copy => { copy.components[0].data.MAX_ITERATIONS = "21"; },
        copy => { copy.components[1].data.settings.MAX_ITERATIONS = "11"; },
        copy => { copy.components[1].data.settings.NOTE = "synthetic excluded value"; },
        copy => { copy.components[1].data.permissions = { terminal: true }; },
        copy => { copy.components[1].data.settings = [11]; },
        copy => { copy.components[1].data.rootPath = "/synthetic/elsewhere"; },
        copy => { copy.components[1].data.profileVersion = "2"; },
        copy => { copy.components[2].data.sourceProjectId = oldA; },
        copy => { copy.components.push(member("notes", { text: "synthetic excluded value" })); }
    ]) {
        const copy = structuredClone(payload);
        alter(copy);
        for (const component of copy.components) component.sha256 = hash(component.data);
        assert.throws(() => plan(copy), { code: "OS_INSTALL_RESTORE_MANIFEST" });
    }
    const corrupt = structuredClone(payload);
    corrupt.components[1].data.settings.MAX_ITERATIONS = 15;
    assert.throws(() => plan(corrupt), { code: "OS_INSTALL_RESTORE_INTEGRITY" });
    assert.throws(() => plan(payload, undefined, "0".repeat(64)), { code: "OS_INSTALL_RESTORE_REVIEW" });
    assert.deepEqual(fs.readdirSync(root), ["workspaces"]);
});

test("absent, duplicated, stale or occupied reattachments cannot target a live workspace", { skip: process.platform !== "linux" }, t => {
    const { root, workspaceRoot, map, payload, plan } = fresh(t);
    for (const replaced of [{...map[0], sourceProjectId: oldB}, {...map[0], destinationProjectId: map[1].destinationProjectId},
        {...map[0], destinationFolder: "beta"}, {...map[0], destinationProjectId: oldA}, {...map[0], permissions: { read: true }}]) {
        assert.throws(() => plan(payload, [replaced, map[1]]), { code: "OS_INSTALL_RESTORE_MAPPING" });
    }
    assert.throws(() => plan(payload, []), { code: "OS_INSTALL_RESTORE_TARGET" });
    fs.mkdirSync(path.join(root, "data"));
    assert.throws(() => plan(), { code: "OS_INSTALL_RESTORE_TARGET" });
    fs.rmdirSync(path.join(root, "data"));
    const oldFile = path.join(workspaceRoot, "alpha", "existing.txt");
    fs.writeFileSync(oldFile, "untouched synthetic data");
    assert.throws(() => plan(), { code: "OS_INSTALL_RESTORE_MAPPING" });
    assert.equal(fs.readFileSync(oldFile, "utf8"), "untouched synthetic data");
    fs.unlinkSync(oldFile);
    fs.rmdirSync(path.join(workspaceRoot, "alpha"));
    fs.symlinkSync(path.join(workspaceRoot, "beta"), path.join(workspaceRoot, "alpha"));
    assert.throws(() => plan(), { code: "OS_INSTALL_RESTORE_TARGET" });
});

test("archive review binds the fixed wire bytes to the same held destination plan", { skip: process.platform !== "linux" }, t => {
    const { root, workspaceRoot, map, payload, plan } = fresh(t);
    const bytes = wire(payload);
    const reviewed = hashBytes(bytes);
    const check = (candidate, digest = hashBytes(candidate)) => beginFreshRestoreArchiveReview(candidate, digest, root, map);
    const review = check(bytes, reviewed);
    t.after(review.close);
    assert.equal(review.fileSha256, reviewed);
    assert.deepEqual(review.plan, plan());
    bytes.fill(0);
    assert.deepEqual(review.recheck(), review.plan, "later caller buffer changes cannot change reviewed data");

    const foreign = structuredClone(payload);
    foreign.components[0] = member("core-tunings", { MAX_RUN_MS: 6500 });
    assert.throws(() => check(wire(foreign), reviewed), { code: "OS_INSTALL_RESTORE_ARCHIVE_REVIEW" });
    assert.throws(() => check(wire(payload), hash(payload)), { code: "OS_INSTALL_RESTORE_ARCHIVE_REVIEW" });
    const rendered = wire(payload).toString("utf8");
    for (const different of [Buffer.from(" " + rendered), Buffer.from(rendered.replace('"version":1', '"version":1,"version":1')),
        Buffer.from("\ufeff" + rendered), Buffer.from(rendered.trimEnd()), Buffer.from([0xff]), Buffer.alloc(33 * 1024)]) {
        assert.throws(() => check(different), { code: "OS_INSTALL_RESTORE_ARCHIVE" });
    }
    const forbidden = structuredClone(payload);
    forbidden.components[0] = member("core-tunings", { EXTRA: true });
    assert.throws(() => check(wire(forbidden)), { code: "OS_INSTALL_RESTORE_MANIFEST" });
    assert.deepEqual(fs.readdirSync(root), ["workspaces"]);
    assert.deepEqual(fs.readdirSync(path.join(workspaceRoot, "alpha")), []);
    fs.rmdirSync(path.join(workspaceRoot, "beta"));
    fs.mkdirSync(path.join(workspaceRoot, "beta"), {mode: 0o700});
    assert.throws(review.recheck, { code: "OS_INSTALL_RESTORE_TARGET_CHANGED" });
});

const { beginInstallationImage, RECEIPT } = require(path.join(repo, "agent/os/InstallationRestoreImage"));

test("installation image contains deterministic allowlisted settings and a redacted receipt, but writes nothing", { skip: process.platform !== "linux" }, t => {
    const { root, workspaceRoot, map, payload } = fresh(t);
    const bytes = wire(payload);
    const image = beginInstallationImage(bytes, hashBytes(bytes), root, [...map].reverse());
    t.after(image.close);
    const [global, alpha, beta, receipt] = image.files();
    assert.deepEqual([global.name, alpha.name, beta.name, receipt.name], ["settings-overrides.json",
        `projects/${map[0].destinationProjectId}/project.json`, `projects/${map[1].destinationProjectId}/project.json`, RECEIPT]);
    assert.deepEqual(JSON.parse(global.bytes), { MAX_RUN_MS: 4500, MAX_ITERATIONS: 21 });
    assert.deepEqual(JSON.parse(alpha.bytes), { version: "1", settings: { MAX_ITERATIONS: 11, AGENT_VERBOSE: false } });
    const recorded = JSON.parse(receipt.bytes);
    assert.equal(recorded.archiveSha256, hashBytes(bytes));
    assert.equal(recorded.targetDigest, image.targetDigest);
    assert.deepEqual(recorded.plannedFiles, [global, alpha, beta].map(({ name, bytes: memberBytes }) => ({ name, sha256: hashBytes(memberBytes) })));
    assert.doesNotMatch(Buffer.concat([global.bytes, alpha.bytes, beta.bytes, receipt.bytes]).toString("utf8"), /prj-old|permissions|grants|registry\.json|restore-planning-/);
    global.bytes.fill(0);
    assert.deepEqual(JSON.parse(image.files()[0].bytes), { MAX_RUN_MS: 4500, MAX_ITERATIONS: 21 });
    assert.deepEqual(fs.readdirSync(root), ["workspaces"]);
    assert.deepEqual(fs.readdirSync(path.join(workspaceRoot, "alpha")), []);
    fs.mkdirSync(path.join(workspaceRoot, "beta", "occupied"));
    assert.throws(image.files, { code: "OS_INSTALL_RESTORE_TARGET_CHANGED" });
});

const { projectCapturedInstallation } = require(path.join(repo, "agent/os/InstallationBackupProjection"));
const saved = input => Buffer.from(JSON.stringify(input));

test("cold-source projection emits only typed overlays and restores those exact bytes into a read-only image", { skip: process.platform !== "linux" }, t => {
    const { root, map } = fresh(t);
    const settings = saved({ MAX_ITERATIONS: 22, MAX_RUN_MS: 5100, AGENT_API_KEY: "fixture-excluded-global-value" });
    const first = { sourceProjectId: oldA,
        workspaceProfile: saved({ version: "1", hooks: { after: "fixture-excluded-hook" }, settings: { MAX_ITERATIONS: "7", AGENT_VERBOSE: "0" } }),
        centralProfile: saved({ version: "1", settings: { MAX_ITERATIONS: 18, CONSOLE_PASSWORD: "fixture-excluded-cap" } }) };
    const second = { sourceProjectId: oldB, workspaceProfile: null, centralProfile: saved({ settings: { KEEP_RECENT_EXCHANGES: 4 } }) };
    const bytes = projectCapturedInstallation(settings, [second, first]);
    assert.deepEqual(projectCapturedInstallation(settings, [first, second]), bytes);
    assert.doesNotMatch(bytes.toString(), /fixture-excluded|AGENT_API_KEY|CONSOLE_PASSWORD|hooks|permissions|restore-planning-/);
    const review = beginFreshRestoreArchiveReview(bytes, hashBytes(bytes), root, map);
    t.after(review.close);
    assert.deepEqual(review.plan.core, { MAX_ITERATIONS: 22, MAX_RUN_MS: 5100 });
    assert.deepEqual(review.plan.workspaces.map(row => row.settings), [{ AGENT_VERBOSE: false, MAX_ITERATIONS: 18 }, { KEEP_RECENT_EXCHANGES: 4 }]);
    assert.deepEqual(fs.readdirSync(root), ["workspaces"]);
});

test("cold-source projection refuses ambiguous or unsupported selected tuning data without echoing bytes", () => {
    const item = { sourceProjectId: oldA, workspaceProfile: saved({ settings: { MAX_ITERATIONS: 7 } }), centralProfile: null };
    for (const [global, rows] of [[saved({ MAX_RUN_MS: "not-a-number" }), [item]], [Buffer.from([0xff]), [item]],
        [null, [item, item]], [null, [{ ...item, sourceProjectId: "unbound" }]], [null, [{ ...item, sourcePath: "/irrelevant" }]],
        [null, [{ ...item, centralProfile: saved({ version: "2", settings: {} }) }]],
        [null, [{ ...item, centralProfile: saved({ settings: { MAX_ITERATIONS: "fixture-invalid-effective-value" } }) }]]]) {
        assert.throws(() => projectCapturedInstallation(global, rows), { code: "OS_INSTALL_BACKUP_SOURCE_INVALID",
            message: "The reviewed installation settings source could not be projected. No archive was written." });
    }
});
