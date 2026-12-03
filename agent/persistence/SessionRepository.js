"use strict";

const fs = require("fs");
const path = require("path");

const settings = require("../config");
const dataRoot = require("../persistence/DataRoot");
const AtomicFile = require("./AtomicFile");

const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const JsonRepository = require("./JsonRepository");
const { safeId } = require("./SafeIdentifier");
const SchemaVersion = require("./SchemaVersion");
const BestEffort = require("../runtime/BestEffort");


/*
|--------------------------------------------------------------------------
| Session repository (EXECUTION_PLAN Phase 18)
|--------------------------------------------------------------------------
|
| Canonical session repository. Paths and file shape remain stable;
| JSON writes are atomic.
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| Sessions
|--------------------------------------------------------------------------
|
| A console that keeps the conversation in the browser loses it on
| reload, and a run whose events only exist in memory cannot be reviewed
| afterwards. A session is therefore a file:
|
|   .agent/sessions/index.json     one line per session, for the list
|   .agent/sessions/<id>.json      the whole thing
|
| The whole thing means: the messages exchanged, the events exactly as
| they were streamed, and the full record of every tool call. That is
| what lets a stored session be replayed into the same conversation, plan,
| execution and events cards the live run drew, instead of a summary.
|
| Everything is capped, because a session that grows without bound is
| the same problem as a transcript that grows without bound.
|--------------------------------------------------------------------------
*/

const SESSION_VERSION = SchemaVersion.CURRENT.session;


/* Phase 8: the directory lives under the active project's data root;
   the root argument is how out-of-run callers name it directly. */
function sessionsDirectory(root) {

    return path.join(dataRoot.resolveRoot(root), "sessions");
}


function indexPath(root) {

    return path.join(sessionsDirectory(root), "index.json");
}


function sessionPath(id, root) {

    return path.join(sessionsDirectory(root), `${safeId(id)}.json`);
}


function newId() {

    return `s-${
        new Date().toISOString().replace(/[:.]/g, "-")
    }-${Math.random().toString(36).slice(2, 7)}`;
}


/* the default workspace's data root, whatever run happens to be in scope */
function defaultRoot() {

    return dataRoot.defaultDataRoot();
}


function emptySession(id) {

    const stamp = new Date().toISOString();

    return {
        version: SESSION_VERSION,
        id: id || newId(),
        title: null,
        workspace: WORKSPACE_ROOT,
        project_id: null,
        project_name: null,
        created_at: stamp,
        updated_at: stamp,
        status: "idle",
        turns: 0,
        messages: [],
        events: [],
        calls: []
    };
}


function loadIndex(root) {

    const parsed =
        JsonRepository.readJson(indexPath(root), { sessions: [] });

    return {
        sessions:
            Array.isArray(parsed.sessions)
                ? parsed.sessions
                : []
    };
}


function saveIndex(index, root, { fsync = true } = {}) {

    JsonRepository.writeJson(indexPath(root), index, { fsync });

    return index;
}


function summarise(session) {

    return {
        id: session.id,

        title:
            session.title ||
            titleFrom(session),

        workspace: session.workspace || WORKSPACE_ROOT,

        project_id: session.project_id || null,

        ...(session.project_name ? { project_name: session.project_name } : {}),

        created_at: session.created_at,

        updated_at: session.updated_at,

        status: session.status,

        turns: session.turns,

        messages: session.messages.length,

        events: session.events.length,

        calls: session.calls.length
    };
}


/*
| The first thing the operator asked is the best name a session can
| have, and it costs nothing to derive.
*/

function titleTextOf(content) {

    if (typeof content === "string") {
        return content;
    }

    if (Array.isArray(content)) {
        return content
            .map(part => {
                if (typeof part === "string") return part;
                if (part && typeof part === "object" && typeof part.text === "string") return part.text;
                return "";
            })
            .filter(Boolean)
            .join(" ");
    }

    if (content && typeof content === "object" && typeof content.text === "string") {
        return content.text;
    }

    return "";
}


function titleFrom(session) {

    const first =
        session.messages.find(
            message => message.role === "user"
        );

    if (!first) {
        return "New conversation";
    }

    const text =
        titleTextOf(first.content).trim().split("\n")[0];

    return text.length > 60
        ? `${text.slice(0, 60)}…`
        : text || "New conversation";
}


function loadSession(id, root) {

    const parsed =
        JsonRepository.readJson(sessionPath(id, root), null);

    if (!parsed) {
        return null;
    }

    const migrated = SchemaVersion.migrate("session", parsed);
    const document = migrated.document || parsed;

    const session = emptySession(id);

    return {
        ...session,
        ...document,

        messages: Array.isArray(document.messages) ? document.messages : [],
        events: Array.isArray(document.events) ? document.events : [],
        calls: Array.isArray(document.calls) ? document.calls : []
    };
}


function trim(session) {

    const messageLimit =
        settings.get("SESSION_MAX_MESSAGES");

    const eventLimit =
        settings.get("SESSION_MAX_EVENTS");

    const callLimit =
        settings.get("SESSION_MAX_CALLS");

    if (session.messages.length > messageLimit) {

        session.messages =
            session.messages.slice(-messageLimit);
    }

    if (session.events.length > eventLimit) {

        session.events =
            session.events.slice(-eventLimit);
    }

    if (session.calls.length > callLimit) {

        session.calls =
            session.calls.slice(-callLimit);
    }

    return session;
}


/*
| Plan D4: the file is compact JSON (a third smaller than the indented form
| for a typical tool-heavy session). A save is always atomic (temp file +
| rename), so a process killed mid-turn leaves the previous or the new
| version; `durable: false` (the checkpoints taken while a turn runs) skips
| the fsync, which only matters for a power loss. The save at the end of a
| turn, and every other caller, keeps the default fsync.
*/
function saveSession(session, root, { durable = true } = {}) {

    if (settings.get("SESSIONS_ENABLED") !== true) {
        return session;
    }

    fs.mkdirSync(sessionsDirectory(root), { recursive: true });

    session.updated_at = new Date().toISOString();

    session.title =
        session.title || titleFrom(session);

    trim(session);

    AtomicFile.writeFile(
        sessionPath(session.id, root),
        `${JSON.stringify(session)}\n`,
        { encoding: "utf8", fsync: durable !== false }
    );

    const index = loadIndex(root);

    const summary = summarise(session);

    const existing =
        index.sessions.findIndex(
            item => item.id === session.id
        );

    if (existing === -1) {

        index.sessions.unshift(summary);

    } else {

        index.sessions[existing] = summary;
    }

    /*
    | Newest first, so the list needs no sorting in the browser, and
    | bounded, so a workspace used for a year still opens quickly.
    */

    index.sessions.sort((left, right) => {
        const a = String(left.updated_at || "");
        const b = String(right.updated_at || "");
        return a === b ? 0 : (b > a ? 1 : -1);
    });

    const limit =
        settings.get("SESSION_MAX_KEPT");

    for (const dropped of index.sessions.slice(limit)) {

        /* already gone */
        BestEffort.removeFile(sessionPath(dropped.id, root));
    }

    index.sessions = index.sessions.slice(0, limit);

    saveIndex(index, root, { fsync: durable !== false });

    return session;
}


function listSessions(root) {

    return loadIndex(root).sessions;
}


function deleteSession(id, root) {

    const index = loadIndex(root);

    const before = index.sessions.length;

    index.sessions =
        index.sessions.filter(item => item.id !== id);

    /* already gone */
    BestEffort.removeFile(sessionPath(id, root));

    saveIndex(index, root);

    return index.sessions.length !== before;
}


module.exports = {
    sessionsDirectory,
    indexPath,
    sessionPath,
    defaultRoot,
    emptySession,
    loadSession,
    saveSession,
    listSessions,
    deleteSession,
    loadIndex,
    saveIndex,
    summarise,
    titleFrom,
    safeId
};
