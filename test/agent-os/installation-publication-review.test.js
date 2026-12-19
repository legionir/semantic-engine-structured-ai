"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { encodeInstallationTunings } = require("../../agent/os/InstallationRestorePlan");
const { beginInstallationImage } = require("../../agent/os/InstallationRestoreImage");
const { reconcileInstallationPublication, RECEIPT } = require("../../agent/os/InstallationPublicationReview");
const { projectRootHash } = require("../../agent/projects/ProjectRegistry");

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const linux = { skip: process.platform !== "linux" };
const invalid = { code: "OS_INSTALL_PUBLICATION_READBACK" };

function fixture(t, selected = true) {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "installation-readback-")));
    t.after(() => fs.rmSync(top, { recursive: true, force: true }));
    const target = path.join(top, "target"), workspaces = path.join(target, "workspaces"), alpha = path.join(workspaces, "alpha");
    const stage = path.join(top, "stage"), active = path.join(target, "installation");
    for (const directory of [target, workspaces, stage, ...(selected ? [alpha] : [])]) fs.mkdirSync(directory, { mode: 0o700 });
    const sourceProjectId = "prj-old-alpha-00112233", destinationProjectId = `prj-alpha-${projectRootHash(alpha)}`;
    const bytes = encodeInstallationTunings({ MAX_ITERATIONS: 22 }, selected ? [{ sourceProjectId, settings: { MAX_ITERATIONS: 16 } }] : []);
    const image = beginInstallationImage(bytes, sha256(bytes), target, selected ? [{ sourceProjectId, destinationProjectId, destinationFolder: "alpha" }] : []);
    t.after(image.close);
    const review = image.reconciliationReview(), files = image.files();
    const populate = directory => {
        for (const { name, bytes } of files) {
            const child = path.join(directory, name);
            fs.mkdirSync(path.dirname(child), { recursive: true, mode: 0o700 });
            fs.writeFileSync(child, bytes, { mode: 0o600, flag: "wx" });
        }
    };
    populate(stage);
    function fixtureCut() {
        image.close();
        // Model the resulting tree without claiming this is a supported
        // publisher or that an actual native rename was observed.
        fs.renameSync(stage, active);
    }
    return { top, target, workspaces, alpha, stage, active, review, image, files, populate, fixtureCut,
        read: () => reconcileInstallationPublication(target, review) };
}

function cold(f, review = f.review) {
    const child = spawnSync(process.execPath, [path.join(__dirname, "fixtures", "installation-publication-readback.js"),
        f.target, JSON.stringify(review)], { encoding: "utf8", timeout: 5000 });
    assert.ifError(child.error);
    return child;
}

test("cold readback distinguishes no active publication from the exact reviewed tree without a held image", linux, t => {
    const f = fixture(t);
    assert.deepEqual(f.read(), { outcome: "not-present" });
    assert.deepEqual(JSON.parse(cold(f).stdout), { outcome: "not-present" });
    assert.equal(fs.existsSync(f.stage), true);
    assert.doesNotMatch(JSON.stringify(f.review), /prj-old|project\.json|\/tmp\/|MAX_ITERATIONS/);
    f.fixtureCut();
    assert.throws(f.image.reconciliationReview, { code: "OS_INSTALL_RESTORE_TARGET_CHANGED" });
    const child = cold(f);
    assert.equal(child.status, 0, child.stderr);
    const expected = { outcome: "verified-present", archiveSha256: f.review.archiveSha256, targetDigest: f.review.targetDigest,
        receiptSha256: f.review.receiptSha256, files: 3 };
    assert.deepEqual(JSON.parse(child.stdout), expected);
    assert.deepEqual(f.read(), expected);
    assert.deepEqual(f.read(), expected);
    for (const { name, bytes } of f.files) assert.deepEqual(fs.readFileSync(path.join(f.active, name)), bytes);
    assert.deepEqual(fs.readdirSync(f.alpha), []);
    assert.deepEqual(fs.readdirSync(f.target).sort(), ["installation", "workspaces"]);
});

test("wrong target, extra content, mismatched proof, and changed member never count as verified", linux, t => {
    const f = fixture(t), other = fixture(t);
    f.fixtureCut();
    const receiptPath = path.join(f.active, RECEIPT), core = path.join(f.active, "settings-overrides.json");
    const originalReceipt = fs.readFileSync(receiptPath), originalCore = fs.readFileSync(core);
    assert.throws(() => reconcileInstallationPublication(f.target, other.review), invalid);
    assert.throws(() => reconcileInstallationPublication(other.target, f.review), invalid);
    const foreign = { ...f.review, archiveSha256: "0".repeat(64) };
    const refused = cold(f, foreign);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.equal(refused.stderr.trim(), invalid.code);
    for (const bad of [Buffer.from(" "), Buffer.alloc(32 * 1024 + 1), Buffer.from('{"MAX_ITERATIONS":40}\n')]) {
        fs.writeFileSync(core, bad);
        assert.throws(f.read, invalid);
        assert.deepEqual(fs.readFileSync(core), bad);
    }
    fs.writeFileSync(core, originalCore);
    fs.writeFileSync(receiptPath, Buffer.concat([originalReceipt, Buffer.from(" ")]));
    assert.throws(f.read, invalid);
    fs.writeFileSync(receiptPath, originalReceipt);
    fs.mkdirSync(path.join(f.active, "unexpected"));
    assert.throws(f.read, invalid);
    fs.rmdirSync(path.join(f.active, "unexpected"));
    assert.equal(f.read().outcome, "verified-present");
    fs.mkdirSync(path.join(f.alpha, "new-occupant"));
    assert.throws(f.read, invalid);
    fs.rmdirSync(path.join(f.alpha, "new-occupant"));
    assert.throws(f.read, invalid, "the directory changed even after the visible name was removed");
});

test("a different internally complete generation is not accepted by the original independent review", linux, t => {
    const f = fixture(t, false);
    // Two legitimate fixture plans for the same still-empty destination.
    // Neither one is obtained from the installed receipt.
    const otherBytes = encodeInstallationTunings({ MAX_ITERATIONS: 45 }, []);
    const other = beginInstallationImage(otherBytes, sha256(otherBytes), f.target, []);
    t.after(other.close);
    const otherReview = other.reconciliationReview(), otherFiles = other.files();
    assert.equal(f.review.rootSha256, otherReview.rootSha256);
    assert.equal(f.review.workspaceParentSha256, otherReview.workspaceParentSha256);
    assert.notEqual(f.review.receiptSha256, otherReview.receiptSha256);
    assert.deepEqual(f.read(), { outcome: "not-present" });
    assert.deepEqual(JSON.parse(cold(f, otherReview).stdout), { outcome: "not-present" });
    for (const { name, bytes } of otherFiles) fs.writeFileSync(path.join(f.stage, name), bytes);
    other.close();
    f.fixtureCut();

    // Independent cold readback rejects the entire other generation, even
    // though its receipt and every file match each other and the target.
    const mismatch = cold(f);
    assert.equal(mismatch.status, 1);
    assert.equal(mismatch.stdout, "");
    assert.equal(mismatch.stderr.trim(), invalid.code);
    const verified = cold(f, otherReview);
    assert.equal(verified.status, 0, verified.stderr);
    assert.deepEqual(JSON.parse(verified.stdout), { outcome: "verified-present", archiveSha256: otherReview.archiveSha256,
        targetDigest: otherReview.targetDigest, receiptSha256: otherReview.receiptSha256, files: 2 });
    for (const { name, bytes } of otherFiles) assert.deepEqual(fs.readFileSync(path.join(f.active, name)), bytes);
});

test("identical bytes through links, wrong modes or a replaced target do not count as publication", linux, t => {
    const f = fixture(t, false);
    f.fixtureCut();
    assert.equal(f.read().files, 2);
    const core = path.join(f.active, "settings-overrides.json"), external = path.join(f.top, "same-bytes");
    fs.renameSync(core, external);
    for (const link of [fs.symlinkSync, fs.linkSync]) {
        link(external, core);
        assert.throws(f.read, invalid);
        fs.unlinkSync(core);
    }
    fs.renameSync(external, core);
    fs.chmodSync(core, 0o644);
    assert.throws(f.read, invalid);
    fs.chmodSync(core, 0o600);
    assert.equal(f.read().outcome, "verified-present");
    fs.renameSync(f.target, path.join(f.top, "other-root"));
    fs.mkdirSync(f.target, { mode: 0o700 });
    fs.mkdirSync(f.workspaces, { mode: 0o700 });
    fs.mkdirSync(f.active, { mode: 0o700 });
    f.populate(f.active);
    assert.throws(f.read, invalid);
});
