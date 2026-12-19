"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ContractError } = require("./Contracts");

const sessionPattern = /^s-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-z0-9]{5}(?![\s\S])/;
const turnPattern = /^turn-\d{1,16}-[1-9]\d{0,9}(?![\s\S])/;
const MAX_SESSION_BYTES = 8 * 1024 * 1024;
const sessionIdValid = id => typeof id === "string" && sessionPattern.test(id);
const turnIdValid = id => typeof id === "string" && turnPattern.test(id);

function validSessionRef(value) {
    return Boolean(value && Object.keys(value).length === 3 && value.schemaVersion === 1 &&
        sessionIdValid(value.sessionId) && turnIdValid(value.turnId));
}

function unavailable() {
    return new ContractError("OS_PROJECT_VALIDATION_SESSION", "The exact active Run and turn need a current saved Session in this project.");
}

// Read the existing Session file directly, without the general reader's legacy
// defaults or migration. Do not return or persist any Session content.
function readScopedSession(root, sessionId) {
    const { sessionPath } = require("../persistence/SessionRepository");
    const canonicalRoot = fs.realpathSync(root);
    const directory = path.join(canonicalRoot, "sessions");
    if (fs.realpathSync(directory) !== directory) throw unavailable();
    const file = sessionPath(sessionId, canonicalRoot);
    const listed = fs.lstatSync(file);
    if (!listed.isFile() || listed.size > MAX_SESSION_BYTES) throw unavailable();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.dev !== listed.dev || opened.ino !== listed.ino || opened.size !== listed.size) throw unavailable();
        const bytes = Buffer.alloc(opened.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
            if (!count) break;
            length += count;
        }
        if (length !== opened.size) throw unavailable();
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    } finally { fs.closeSync(fd); }
}

function currentSessionRef(run, sessionId) {
    const { project, projectId, runId, turnId, projectAccess } = run;
    if (!sessionIdValid(sessionId) || !turnIdValid(turnId) || projectAccess?.projectId !== projectId ||
        typeof project?.dataRoot !== "string" || !path.isAbsolute(project.dataRoot)) throw unavailable();
    if (require("../config").get("SESSIONS_ENABLED") !== true) throw unavailable();
    let session;
    try { session = readScopedSession(project.dataRoot, sessionId); }
    catch { throw unavailable(); }
    if (!session || session.version !== require("../persistence/SchemaVersion").CURRENT.session || session.id !== sessionId ||
        session.project_id !== projectId || !Array.isArray(session.messages) || !Array.isArray(session.events) ||
        !session.messages.some(message => message?.role === "user" && message.turn_id === turnId)) throw unavailable();
    const owners = session.events.filter(event => event?.type === "session:message" && event.background === true &&
        event.message?.role === "user" && event.message.turn_id === turnId);
    if (owners.length !== 1 || owners[0].session !== sessionId || owners[0].project_id !== projectId) throw unavailable();
    const starts = session.events.filter(event => event?.type === "run:start" && event.turn_id === turnId);
    if (starts.length !== 1 || starts[0].run_id !== runId || starts[0].project_id !== projectId) throw unavailable();
    return { schemaVersion: 1, sessionId, turnId };
}

module.exports = { validSessionRef, currentSessionRef };
