"use strict";

/* The supervisor must never interpret a lost or replaced state as success. */
function confirmationStatus(state, jobId) {
    if (!state || typeof state !== "object" || !state.id) return { status: "failed", reason: "the restart state is missing or invalid" };
    if (state.id !== jobId) return { status: "superseded", reason: "the restart state belongs to a different job" };
    if (state.status === "done") return { status: "done" };
    if (state.status === "restarting") return { status: "waiting" };
    return { status: "failed", reason: state.error || `the restart state is ${state.status || "invalid"}` };
}

module.exports = { confirmationStatus };
