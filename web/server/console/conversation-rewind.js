"use strict";

/*
|--------------------------------------------------------------------------
| Rewinding a conversation to one of the operator's messages
|--------------------------------------------------------------------------
|
| Editing or deleting a message the operator sent takes the conversation
| back to just before it: that message and everything after it leave the
| transcript, the model history and the event buffer. An edit then sends
| the new words as the next turn, so the answer is regenerated from that
| point; a delete stops there.
|
| A message is named by its turn (turn_id): the transcript's user message
| of that turn, and the history's message the run marked with the same id
| (agent/runtime/AgentRun). Files the removed turns changed stay as they
| are; the Changes panel reverts a run's files.
|
| Part of the console server's closure (ServerImplementation).
*/


function fail(status, message) {

    return Object.assign(new Error(message), { status });
}


/* the operator's own message of a turn (a correction rides on a turn) */
function isTurnMessage(message, turnId) {

    return Boolean(
        message &&
        message.role === "user" &&
        message.turn_id === turnId &&
        message.kind !== "correction"
    );
}


/* where the model history goes back to: -1 when it cannot be told */
function historyCut(history, transcript, index, turnId) {

    const marked = history.findIndex(message => message && message.role === "user" && message.turn_id === turnId);

    if (marked !== -1) {
        return marked;
    }

    /* the conversation's first message: nothing before it is kept */
    if (!transcript.slice(0, index).some(message => message && message.role === "user")) {
        return 0;
    }

    /* a conversation saved before turns were marked: the same words */
    const words = transcript[index].content;

    for (let at = history.length - 1; at >= 0; at--) {
        if (history[at] && history[at].role === "user" && history[at].content === words) {
            return at;
        }
    }

    return -1;
}


/* what a rewind to this turn removes; throws when it cannot be done */
function planRewind(transcript, history, turnId) {

    const index = transcript.findIndex(message => isTurnMessage(message, turnId));

    if (index === -1) {
        throw fail(404, "that message is not in this conversation");
    }

    const historyAt = historyCut(history, transcript, index, turnId);

    if (historyAt === -1) {
        throw fail(409, "this conversation was saved by an older version and cannot be rewound; start a new conversation instead");
    }

    const turns = new Set(
        transcript.slice(index).map(message => message && message.turn_id).filter(Boolean)
    );

    return { index, historyAt, turns, message: transcript[index] };
}


function cutTranscript(transcript, turnId) {

    const index = transcript.findIndex(message => isTurnMessage(message, turnId));

    return index === -1 ? 0 : transcript.splice(index).length;
}


function dropTurnEvents(events, turns) {

    let kept = 0;

    for (const event of events) {
        if (!(event && event.turn_id && turns.has(event.turn_id))) {
            events[kept++] = event;
        }
    }

    events.length = kept;
}


module.exports = function createConversationRewind(shared) {

    const {
        conversations,
        runtime,
        state
    } = shared;


    /*
    | Which conversation holds a project's (or, with projectId null, the
    | console's own) transcript and history right now.
    */
    function holdersOf(projectId) {

        const conv = projectId ? conversations.get(projectId) : null;

        if (projectId && conv && conv.background) {
            return { primary: conv, mirror: null, foreground: false };
        }

        const heldByForeground = projectId ? state.projectId === projectId : true;

        if (heldByForeground) {

            const mirror = state.projectId ? conversations.get(state.projectId) : null;

            return {
                primary: { messages: state.session.messages, history: state.history, events: state.events },
                mirror: mirror && !mirror.background ? mirror : null,
                foreground: true
            };
        }

        if (!conv) {
            throw fail(404, "that message is not in this conversation");
        }

        return { primary: conv, mirror: null, foreground: false };
    }


    function busy(projectId) {

        if (state.discussion && state.discussion.status === "running") {
            return true;
        }

        if (!projectId) {
            return state.status === "running";
        }

        return conversations.busy(projectId) || (state.projectId === projectId && state.status === "running");
    }


    function rewind(projectId, turnId) {

        if (typeof turnId !== "string" || turnId.trim() === "") {
            throw fail(400, "turn_id is required");
        }

        if (busy(projectId)) {
            throw fail(409, "stop the running task before editing or deleting a message");
        }

        const { primary, mirror, foreground } = holdersOf(projectId || null);

        const plan = planRewind(primary.messages, primary.history, turnId);

        primary.messages.splice(plan.index);
        primary.history.splice(plan.historyAt);
        dropTurnEvents(primary.events, plan.turns);

        if (mirror) {
            cutTranscript(mirror.messages, turnId);
            mirror.history = state.history.slice();
            dropTurnEvents(mirror.events, plan.turns);
        }

        if (foreground) {
            state.answer = null;
            state.error = null;
            state.session.turns = state.session.messages.filter(message => message.role === "user").length;
            shared.saveSession();
        } else {
            primary.answer = null;
            primary.error = null;
            conversations.saveConversation(primary);
        }

        const owner = foreground ? state.projectId : projectId;

        runtime.events.emit("session:rewound", {
            turn_id: turnId,
            removed_turns: [...plan.turns],
            ...(owner ? { project_id: owner } : {})
        });

        return {
            rewound: true,
            turn_id: turnId,
            removed_turns: plan.turns.size,
            text: String(plan.message.content || "")
        };
    }


    return {
        conversationRewind: {
            busy,
            rewind
        }
    };
};


module.exports.planRewind = planRewind;
