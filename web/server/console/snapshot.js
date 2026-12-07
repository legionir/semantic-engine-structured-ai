"use strict";


/*
|--------------------------------------------------------------------------
| State snapshot
|--------------------------------------------------------------------------
|
| The console's state as one JSON document, and the per-client view of
| a single event (project-scoped tokens only see their own project).
|
| Part of the console server's closure (ServerImplementation): it reads what
| it needs from `shared`, which the earlier factories have filled in, and
| returns what the later ones and the request handler use.
|
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const { isImageMessage } = core.ImageChannel;
const { publicView: publicUpdateView } = require("./updater");


module.exports = function createSnapshot(shared) {

    const {
        approvalStore,
        conversations,
        projectQueue,
        runtime,
        sessions,
        sessionsEnabled,
        state
    } = shared;

    function snapshot() {

        const context =
            runtime.createRuntimeContext();

        return {
            status:
                state.status,

            task:
                state.task,

            answer:
                state.answer,

            error:
                state.error,

            started_at:
                state.startedAt,

            finished_at:
                state.finishedAt,

            workspace:
                context.runtime.workspace_root,

            /* fixed at start; the bottom bar shows it as "workspace <path>" */
            workspace_dir:
                core.Layout.workspaceFor(context.runtime.workspace_root),

            model:
                runtime.activeModel({}),

            /* the version this server runs: a browser that sees it change offers a reload */
            server:
                shared.updater ? { version: shared.updater.running.version, commit: shared.updater.running.commit } : null,

            update:
                shared.updater ? publicUpdateView(shared.updater.view()) : null,

            approval_mode:
                runtime.getApprovalMode(),

            limits:
                context.runtime,

            settings:
                runtime.settings.all(),

            auto_continue:
                runtime.settings.get("AUTO_CONTINUE") === true,

            cycles:
                state.cycles,

            plan:
                runtime.currentPlanView(),

            turns:
                state.history.filter(
                    message => message.role === "user" && !isImageMessage(message)
                ).length,

            pending_approvals:
                approvalStore.pendingValues().map(
                    request => ({
                        id: request.id,
                        agent: request.agent,
                        tool: request.tool,
                        reason: request.reason,
                        risk: request.risk || null,
                        risk_reason: request.risk_reason || null,
                        arguments: request.arguments,
                        project_id: request.project_id || null
                    })
                ),

            /* the default workspace's own; a project's discussion is shown
               in that project (projectSnapshot) */
            discussion:
                state.discussion && !state.discussion.owner_project
                    ? state.discussion
                    : null,

            agents:
                runtime.registries.AGENTS.map(
                    agent => ({
                        name: agent.name,
                        description: agent.description
                    })
                ),

            tool_groups:
                runtime.registries.TOOL_GROUPS,

            /*
            | Enough for the header to say whether the external servers
            | are up; the full list is behind /api/mcp.
            */

            mcp:
                context.mcp,

            events:
                state.events,

            session:
                sessions.summarise(state.session),

            messages:
                state.session.messages,

            sessions:
                sessionsEnabled()
                    ? sessions.listSessions()
                    : [],

            project:
                runtime.project.loadProject(),

            /* every live conversation, for the console's tabs (P1-03) */
            conversations:
                conversations.list(),

            /* conversations a restart cut off, with Continue (P1-06) */
            interrupted:
                shared.interrupted
                    ? shared.interrupted.list()
                    : []
        };
    }


    function eventForClient(event, client) {

        if (!client) {
            return event;
        }

        const visibleOnProjectStream =
            runtime.events.visibleOnProjectStream;

        const aggregateMetadata =
            runtime.events.aggregateMetadata;

        if (client.projectId) {

            return typeof visibleOnProjectStream === "function"
                ? visibleOnProjectStream(event, client.projectId)
                : (event.project_id === client.projectId ? event : null);
        }

        if (
            client.claims &&
            !consoleAuth.allowsAllProjects(client.claims)
        ) {

            if (
                event.project_id &&
                !consoleAuth.allowsProject(client.claims, event.project_id)
            ) {
                return null;
            }

            if (!event.project_id && typeof aggregateMetadata === "function") {
                return aggregateMetadata(event);
            }
        }

        return event;
    }


    function snapshotFor(claims) {

        const snap = snapshot();

        /* the console's own conversation queues like a project's */
        snap.queue = projectQueue.view(null);

        if (!claims || consoleAuth.allowsAllProjects(claims)) {
            return snap;
        }

        const foregroundAllowed =
            Boolean(state.projectId && consoleAuth.allowsProject(claims, state.projectId));

        if (!foregroundAllowed) {
            snap.status = "idle";
            snap.task = null;
            snap.answer = null;
            snap.error = null;
            snap.started_at = null;
            snap.finished_at = null;
            snap.workspace = null;
            snap.limits = snap.limits ? { ...snap.limits, workspace_root: null } : snap.limits;
            snap.cycles = 0;
            snap.turns = 0;
            snap.plan = null;
            snap.discussion = null;
            snap.session = null;
            snap.messages = [];
            snap.project = null;
            snap.queue = null;
        } else if (
            snap.discussion &&
            snap.discussion.project_id &&
            !consoleAuth.allowsProject(claims, snap.discussion.project_id)
        ) {
            snap.discussion = null;
        }

        snap.sessions =
            snap.sessions.filter(
                item =>
                    item.project_id !== null &&
                    consoleAuth.allowsProject(claims, item.project_id)
            );

        snap.events =
            snap.events
                .map(event => eventForClient(event, { claims }))
                .filter(Boolean);

        snap.pending_approvals =
            snap.pending_approvals.filter(
                item =>
                    Boolean(item.project_id && consoleAuth.allowsProject(claims, item.project_id))
            );

        snap.conversations = conversationsFor(claims, snap.conversations);

        snap.interrupted =
            snap.interrupted.filter(
                item =>
                    item.project_id !== null &&
                    consoleAuth.allowsProject(claims, item.project_id)
            );

        return snap;
    }


    /* the conversations a token may see: its projects, never the default */
    function conversationsFor(claims, list = conversations.list()) {

        if (!claims || consoleAuth.allowsAllProjects(claims)) {
            return list;
        }

        return list.filter(item =>
            item.project_id !== null &&
            consoleAuth.allowsProject(claims, item.project_id)
        );
    }

    function planFor(projectId) {

        try {

            return runtime.runWithProject(
                runtime.resolveRunProjectContext({ projectId }),
                () => runtime.currentPlanView()
            );

        } catch {

            return runtime.currentPlanView();
        }
    }


    /* the project's own buffer first, then what the shared buffer still has */
    function projectEvents(conv, client) {

        const seen = new Set();
        const events = [];

        const add = event => {

            const key = `${event.seq}|${event.type}`;

            if (!seen.has(key)) {
                seen.add(key);
                events.push(event);
            }
        };

        for (const event of conv ? conv.events : []) {
            add(event);
        }

        for (const event of state.events) {

            const visible = eventForClient(event, client);

            if (visible) {
                add(visible);
            }
        }

        return events.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    }


    /*
    | What one project's stream starts from (P1-03). The project's events
    | come from its own buffer, so a conversation that ran while another
    | was on screen replays in full. A conversation the foreground does not
    | hold right now (a background turn, or the foreground moved on) is drawn
    | from the project's own transcript and status.
    */
    function projectSnapshot(projectId, claims) {

        const snap = snapshotFor(claims);

        const conv = conversations.get(projectId);

        snap.project_id = projectId;

        snap.events = projectEvents(conv, { projectId, claims });

        snap.pending_approvals =
            snap.pending_approvals.filter(
                item => item.project_id === projectId
            );

        snap.plan = planFor(projectId);

        snap.queue = projectQueue.view(projectId);

        if (state.projectId !== projectId) {

            let projectWorkspace = null;
            let projectRecord = null;

            try {
                const projectCtx = runtime.resolveRunProjectContext({ projectId });
                projectWorkspace = projectCtx ? projectCtx.workspaceRoot : null;
                projectRecord = runtime.runWithProject(projectCtx, () => runtime.project.loadProject());
            } catch {
                projectWorkspace = null;
                projectRecord = null;
            }

            snap.workspace = projectWorkspace;
            snap.project = projectRecord;
            snap.limits = snap.limits ? { ...snap.limits, workspace_root: projectWorkspace } : snap.limits;
            /* the discussion on screen is this project's only */
            snap.discussion = state.discussion && state.discussion.owner_project === projectId ? state.discussion : null;
        }

        const own =
            conv && (conv.background || state.projectId !== projectId);

        snap.conversation =
            own
                ? (conv.background ? "background" : "project")
                : "foreground";

        /* the project's own transcript, also while the foreground holds it:
           the shared foreground session may hold other conversations too */
        if (conv && !own) {

            snap.messages = conv.messages;
        } else if (!conv && state.projectId !== projectId) {

            Object.assign(snap, {
                status: "idle",
                task: null,
                answer: null,
                error: null,
                started_at: null,
                finished_at: null,
                cycles: 0,
                turns: 0,
                discussion: null,
                messages: [],
                session: null
            });
        }

        if (own) {

            Object.assign(snap, {
                status: conv.status,
                task: conv.task,
                answer: conv.answer,
                error: conv.error,
                started_at: conv.startedAt,
                finished_at: conv.finishedAt,
                cycles: conv.cycles,
                turns: conv.messages.filter(message => message.role === "user").length,
                messages: conv.messages,
                session:
                    conv.session
                        ? sessions.summarise(conv.session)
                        : (state.projectId === projectId ? snap.session : null)
            });
        }

        return snap;
    }


    return {
        snapshot,
        conversationsFor,
        eventForClient,
        projectSnapshot,
        snapshotFor
    };
};
