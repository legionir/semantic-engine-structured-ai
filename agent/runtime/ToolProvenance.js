"use strict";

const nodePath = require("path");

function provenanceFor(bucket, root, projectId, activeProjectRoot, captureBaseline) {
    root = nodePath.resolve(root || bucket.root || activeProjectRoot());
    const owner = projectId || null;
    if (!bucket.root) bucket.root = root;
    // reset(runId, root) can reserve a baseline before a project ID is known.
    const provisional = JSON.stringify([root, null]);
    const key = JSON.stringify([root, owner]);
    if (!bucket.provenance.has(key) && owner && bucket.provenance.has(provisional)) {
        bucket.provenance.set(key, bucket.provenance.get(provisional));
        bucket.provenance.delete(provisional);
        if (bucket.primary === provisional) bucket.primary = key;
    }
    if (!bucket.provenance.has(key)) {
        const target = { root, changed_files: new Set(), change_tracking_complete: true };
        bucket.provenance.set(key, target);
        if (!bucket.primary) bucket.primary = key;
        captureBaseline(target, root);
    }
    return bucket.provenance.get(key);
}


function provenanceView(bucket, root, projectId) {
    if (!bucket) return null;
    if (!root) return bucket.provenance.get(bucket.primary);
    root = nodePath.resolve(root);
    return bucket.provenance.get(JSON.stringify([root, projectId || null])) ||
        bucket.provenance.get(JSON.stringify([root, null])) || null;
}


module.exports = { provenanceFor, provenanceView };
