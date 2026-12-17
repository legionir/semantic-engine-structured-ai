"use strict";

/* Console callers without admin authority may start work in the selected
   workspace, not delegate to other workspaces. This is an execution limit,
   not a credential. A limit inherited from a queue or session is never
   widened by the authority of whoever later resumes it. */
function fromClaims(claims, projectId) {
    return claims?.master === true ? null : restrict(projectId);
}

function restrict(projectId) {
    return Object.freeze({ projectId: typeof projectId === "string" && projectId ? projectId : null });
}

function requireTarget(access, projectId) {
    if (access && (!projectId || projectId !== access.projectId)) {
        throw Object.assign(new Error("This run may act only in its initiating project"), {
            name: "PROJECT_ACCESS_DENIED",
            code: "PROJECT_ACCESS_DENIED",
            status: 403
        });
    }
}

module.exports = { fromClaims, restrict, requireTarget };
