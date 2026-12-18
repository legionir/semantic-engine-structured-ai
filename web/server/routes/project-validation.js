"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const core = require("../../../agent");
const { sendJson } = require("../Response");
const { readBytes } = require("../RequestBody");

const maxBytes = 16 * 1024;
const badInput = new Set(["OS_INVALID_CONTRACT", "OS_PROJECT_VALIDATION_INPUT", "OS_PROJECT_VALIDATION_SCOPE", "OS_PROJECT_VALIDATION_UNSUPPORTED"]);
const route = /^\/manifest-validation(?:\/([a-f0-9-]{36}))?$/;

module.exports = async function projectValidationRoute(shared, request, project) {
    const { req, res, url } = request;
    const match = route.exec(project.suffix);
    const submit = Boolean(match && !match[1] && req.method === "POST");
    if (!submit && !(match?.[1] && req.method === "GET")) return false;
    if (request.requireAdmin()) return true;
    project.requireAccess(project.projectId, submit ? "project:write" : "project:read");
    const record = project.requireRecord(project.projectId);
    const reply = (status, code, error) => sendJson(res, status, { schemaVersion: 1, code, error });
    const settings = shared.runtime.settings;
    const root = settings.get("AGENT_OS_DECLARATIVE_CATALOG");
    if (process.platform !== "linux" || settings.get("AGENT_OS_ENABLE_PROJECT_VALIDATION_SUBMIT") !== "1" || !root || !path.isAbsolute(root)) {
        reply(404, "OS_PROJECT_VALIDATION_ADMISSION_DISABLED", "Project validation submission is not enabled.");
        return true;
    }
    if (url.search) {
        reply(400, "OS_PROJECT_VALIDATION_INPUT", "This route does not take a query string.");
        return true;
    }
    let input;
    if (submit) {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
            reply(415, "OS_PROJECT_VALIDATION_INPUT", "Send an application/json request.");
            return true;
        }
        if (Number(req.headers["content-length"]) > maxBytes) {
            reply(413, "OS_PROJECT_VALIDATION_INPUT", "The request exceeds 16 KiB.");
            return true;
        }
        try {
            const bytes = await readBytes(req, { maxBytes, tooLargeStatus: 413 });
            input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        } catch (error) {
            if (!req.destroyed) reply(error.status === 413 ? 413 : 400, "OS_PROJECT_VALIDATION_INPUT", "Send bounded UTF-8 JSON.");
            return true;
        }
    }
    try {
        const dir = await fs.lstat(root);
        if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0) {
            reply(503, "OS_PROJECT_VALIDATION_UNAVAILABLE", "Choose an existing private catalog owned by the service account.");
            return true;
        }
        const service = core.AgentOsProjectValidation;
        if (submit) {
            sendJson(res, 202, service.admit(root, record.id, input));
        } else {
            const result = await service.status(root, record.id, match[1]);
            if (result) sendJson(res, 200, result);
            else reply(404, "OS_PROJECT_VALIDATION_NOT_FOUND", "No matching validation task exists in this project.");
        }
    } catch (error) {
        if (error.code === "OS_TASK_REQUEST_CONFLICT") reply(409, "OS_PROJECT_VALIDATION_CONFLICT", "This project already used the request key for different input.");
        else if (badInput.has(error.code)) reply(400, "OS_PROJECT_VALIDATION_INPUT", "Use a supported static manifest scoped to this project and a valid request key.");
        else reply(503, "OS_PROJECT_VALIDATION_UNAVAILABLE", "The project validation store is unavailable.");
    }
    return true;
};
