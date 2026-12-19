// These labels describe the handoff only. They are never commands or args.
const workflows = Object.freeze({ tests: "Tests", "code-index": "Code index", database: "Database" });
const projectIdPattern = /^[a-z0-9][a-z0-9._-]{0,127}(?![\s\S])/i;

export function projectTerminalTarget(params) {
    const names = ["project", "open", "workflow"];
    if (names.some(name => params.getAll(name).length !== 1) || [...params.keys()].some(name => !names.includes(name))) return null;
    const projectId = params.get("project"), workflow = params.get("workflow");
    if (params.get("open") !== "project-terminal" || !projectIdPattern.test(projectId) || !Object.hasOwn(workflows, workflow)) return null;
    return { projectId, workflow: workflows[workflow] };
}

export function projectTerminalUrl(projectId, workflow) {
    if (typeof projectId !== "string" || !projectIdPattern.test(projectId) || typeof workflow !== "string" || !Object.hasOwn(workflows, workflow)) return null;
    return `/console?${new URLSearchParams({ project: projectId, open: "project-terminal", workflow })}`;
}
