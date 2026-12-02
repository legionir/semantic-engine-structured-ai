/*
| Event buffer retention (plan U5), the browser's copy of
| web/server/console/event-retention.js: past the cap, the oldest events a
| turn in the conversation does not need go first, so older turns keep
| their steps and their "files changed" button.
*/

export const RETAINED_TYPES = new Set([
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


export function trimEvents(events, max, messages) {

    if (!(max > 0) || events.length <= max + Math.ceil(max / 10)) {
        return events;
    }

    const live = new Set((messages || []).map(message => message && message.turn_id).filter(Boolean));
    let excess = events.length - max;
    const kept = [];

    for (const event of events) {
        const needed = event && event.turn_id && live.has(event.turn_id) && RETAINED_TYPES.has(event.type);
        if (excess > 0 && !needed) {
            excess--;
            continue;
        }
        kept.push(event);
    }

    return excess > 0 ? kept.slice(excess) : kept;
}


/* the server's MAX_CONSOLE_EVENTS (from the settings it sent), so both keep the same */
const caps = new WeakMap();

export function eventCap(state, fallback = 500) {

    const settings = Array.isArray(state.settings) ? state.settings : null;

    if (!settings) return fallback;

    if (!caps.has(settings)) {
        const setting = settings.find(item => item && item.key === "MAX_CONSOLE_EVENTS");
        caps.set(settings, Number(setting && setting.value) || fallback);
    }

    return caps.get(settings);
}
