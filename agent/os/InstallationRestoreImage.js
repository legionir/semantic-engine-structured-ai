"use strict";

// Converts a verified installation settings review to exact staged bytes.
// It never opens a writable path or registers a project.
const { createHash } = require("node:crypto");
const { beginFreshRestoreArchiveReview } = require("./InstallationRestorePlan");
const { RECEIPT, publicationRecord } = require("./InstallationPublicationReview");
const { standaloneActivation } = require("./InstallationStandaloneLayout");

const asBytes = data => Buffer.from(JSON.stringify(data) + "\n", "utf8");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function beginInstallationImage(bytes, expectedFileSha256, targetRoot, mapping) {
    const reviewed = beginFreshRestoreArchiveReview(bytes, expectedFileSha256, targetRoot, mapping);
    try {
        const verified = reviewed.plan;
        const files = [["settings-overrides.json", asBytes(verified.core)]];
        for (const row of [...verified.workspaces].sort((a, b) => a.destinationProjectId.localeCompare(b.destinationProjectId))) {
            files.push([`projects/${row.destinationProjectId}/project.json`, asBytes({ version: row.profileVersion, settings: row.settings })]);
        }
        const receipt = { version: 1, kind: "agent-os-non-secret-installation-stage", archiveSha256: reviewed.fileSha256,
            targetDigest: verified.targetDigest, plannedFiles: files.map(([name, contents]) => ({ name, sha256: sha256(contents) })) };
        const receiptBytes = asBytes(receipt);
        files.push([RECEIPT, receiptBytes]);
        return { archiveSha256: reviewed.fileSha256, targetDigest: verified.targetDigest,
            files() {
                reviewed.recheck();
                // The same digest always leads to the same bytes, even if a
                // caller modifies buffers from an earlier enumeration.
                return files.map(([name, contents]) => ({ name, bytes: Buffer.from(contents) }));
            },
            reconciliationReview() {
                return publicationRecord(reviewed.recheck(), receiptBytes, reviewed.fileSha256);
            },
            standaloneActivationReview(managedProjectsRoot) {
                return standaloneActivation(reviewed.recheck(), managedProjectsRoot);
            }, recheck: reviewed.recheck, close: reviewed.close };
    } catch (error) {
        reviewed.close();
        throw error;
    }
}

module.exports = { beginInstallationImage, RECEIPT };
