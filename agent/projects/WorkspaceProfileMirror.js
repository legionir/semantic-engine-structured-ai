"use strict";

const MIRROR_DELAY_MS = 200;

// A local checkpoint for already-admitted legacy mirrors. It neither pauses
// settings admission nor covers other processes, project writers, or disks.
function createProjectMirror(persist, warn) {
    const pending = new Map();
    let incomplete = false;

    function apply(file, entry) {
        if (pending.get(file) !== entry) return false;
        pending.delete(file);
        clearTimeout(entry.timer);
        try {
            if (persist(entry.projectId, entry.patch, file) !== null) return true;
        } catch {
            incomplete = true;
            warn("Could not write the legacy project settings mirror. The Global change remains saved.");
        }
        incomplete = true;
        return false;
    }

    function enqueue(file, projectId, key, typed) {
        const previous = pending.get(file);
        if (previous) clearTimeout(previous.timer);
        const patch = previous?.patch ?? new Map();
        patch.set(key, typed);
        const entry = { projectId, patch, timer: null };
        entry.timer = setTimeout(() => apply(file, entry), MIRROR_DELAY_MS);
        entry.timer.unref();
        pending.set(file, entry);
    }

    function flush() {
        let written = 0;
        for (const [file, entry] of [...pending]) if (apply(file, entry)) written++;
        // Keep a failure sticky within this process, even if it happened on
        // the normal timer earlier. An empty queue does not mean it drained.
        if (incomplete) {
            const error = new Error("A legacy project settings mirror did not complete. Global settings may already be saved.");
            error.code = "PROJECT_MIRROR_INCOMPLETE";
            throw error;
        }
        return written;
    }

    return { enqueue, flush, prepareFailed() { incomplete = true; } };
}

module.exports = { createProjectMirror };
