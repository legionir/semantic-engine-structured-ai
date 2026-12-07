"use strict";

/*
|--------------------------------------------------------------------------
| Event buffer retention (plan U5)
|--------------------------------------------------------------------------
|
| The console keeps the last MAX_CONSOLE_EVENTS events, but a turn's steps
| (the execution block) and its "files changed" button are drawn from its
| events. Trimming the oldest events blindly made older turns lose both
| after a busy run and a reconnect. Trimming now drops the oldest events
| that are not needed to draw a turn still in the conversation first; a
| turn's own events go only when nothing else is left to drop.
|
| The browser applies the same rule (web/public/app/event-retention.js);
| test/web/reconnect.test.js checks the two lists match.
|--------------------------------------------------------------------------
*/

const RETAINED_TYPES = new Set([
    "agent:iteration",
    "agent:action",
    "tool:graph",
    "tool:start",
    "tool:end",
    "delegation:start",
    "delegation:end",
    "run:malformed",
    "run:snapshot"
]);


/* the turns a conversation still shows */
function liveTurnsOf(messages) {

    const turns = new Set();

    for (const message of messages || []) {
        if (message && message.turn_id) turns.add(message.turn_id);
    }

    return turns;
}


/*
| The buffer, at most `max` events. Trims only past max plus a tenth, so a
| busy stream does not rescan the buffer on every event.
*/
function trimEvents(events, max, liveTurns) {

    if (!(max > 0) || events.length <= max + Math.ceil(max / 10)) {
        return events;
    }

    let excess = events.length - max;
    const kept = [];

    for (const event of events) {
        const needed = event && event.turn_id && liveTurns.has(event.turn_id) && RETAINED_TYPES.has(event.type);
        if (excess > 0 && !needed) {
            excess--;
            continue;
        }
        kept.push(event);
    }

    return excess > 0 ? kept.slice(excess) : kept;
}


module.exports = { RETAINED_TYPES, liveTurnsOf, trimEvents };


/*
|--------------------------------------------------------------------------
| Resuming a stream (plan U5)
|--------------------------------------------------------------------------
|
| Every stored event goes out with an SSE id "<boot>.<seq>.<config>": the
| boot part changes when the server restarts (its sequence starts again),
| the config part is the tag of the configuration this stream's snapshot
| carried. A browser that reconnects sends the last id it drew (the
| browser's own Last-Event-ID, or `since` when the page reconnects
| itself). When the server still holds that event, the snapshot carries
| only the events after it, and leaves the configuration out while the tag
| still matches. Anything else (another boot, an event already dropped)
| gets the full snapshot.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");

const BOOT = crypto.randomBytes(4).toString("hex");

/* the parts of a snapshot that are configuration, not conversation */
const CONFIG_KEYS = ["settings", "agents", "tool_groups"];


function streamId(seq, config) {
    return `${BOOT}.${seq}.${config || "-"}`;
}


/* what a resume id names: { seq, config }, or null (another boot, malformed) */
function parseSince(value) {

    const match = /^([0-9a-f]+)\.(\d+)\.([0-9a-f]+|-)$/.exec(String(value || "").trim());

    if (!match || match[1] !== BOOT) return null;

    return { seq: Number(match[2]), config: match[3] === "-" ? null : match[3] };
}


function configTag(snap) {

    const hash = crypto.createHash("sha1");

    for (const key of CONFIG_KEYS) {
        hash.update(JSON.stringify(snap[key] ?? null));
    }

    return hash.digest("hex").slice(0, 16);
}


/* the last stored event of a snapshot, as a resume id */
function lastStreamId(snap) {

    let last = snap.events_since || 0;

    for (const event of snap.events || []) {
        if (typeof event.seq === "number" && event.seq > last) last = event.seq;
    }

    return streamId(last, snap.config_tag);
}


/*
| The snapshot a reconnecting browser gets, from the resume id it sent
| (parsed). Without one, or when the stream cannot be resumed, the full
| snapshot (tagged).
*/
function resumeSnapshot(snap, resume) {

    const tag = configTag(snap);
    const events = snap.events || [];
    const since = resume ? resume.seq : null;
    const resumable = since !== null &&
        (since === 0 ? events.length === 0 || events[0].seq === 1 : events.some(event => event.seq === since));

    if (!resumable) {
        return { ...snap, config_tag: tag };
    }

    const delta = { ...snap, config_tag: tag, events_since: since, events: events.filter(event => event.seq > since) };

    if (resume.config === tag) {
        for (const key of CONFIG_KEYS) delete delta[key];
        delta.config_unchanged = true;
    }

    return delta;
}


module.exports.BOOT = BOOT;
module.exports.streamId = streamId;
module.exports.parseSince = parseSince;
module.exports.configTag = configTag;
module.exports.lastStreamId = lastStreamId;
module.exports.resumeSnapshot = resumeSnapshot;
