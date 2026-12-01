"use strict";

const { EventEmitter } = require("events");

const { EventContext } = require("./EventContext");
const { EventValidator } = require("./EventValidator");
const { EventProjector } = require("./EventProjector");
const EventRedactor = require("./EventRedactor");
const { TRANSIENT_EVENT_TYPES } = require("./EventTypes");


/*
|--------------------------------------------------------------------------
| Event bus — EXECUTION_PLAN Phase 27
|--------------------------------------------------------------------------
|
| One bus owns production and correlation. Storage/replay/UI consumers use
| the same event object; redaction is an explicit projection, never a silent
| mutation of the durable business event.
|--------------------------------------------------------------------------
*/

class EventBus {

    constructor({ bus, context, validator, projector, clock = Date } = {}) {
        this.bus = bus || new EventEmitter();
        this.bus.setMaxListeners(64);
        this.context = context || new EventContext();
        this.validator = validator || new EventValidator();
        this.projector = projector || new EventProjector();
        this.redactor = EventRedactor;
        this.clock = clock;
        this.sequence = 0;
    }


    currentScope() {
        return this.context.current();
    }


    runWithScope(initial, fn) {
        return this.context.runWithScope(initial, fn);
    }


    withProjectId(projectId, fn) {
        return this.context.withProjectId(projectId, fn);
    }


    setContext(patch) {
        return this.context.set(patch);
    }


    emit(type, payload = {}) {

        this.sequence++;

        const scoped = this.currentScope();
        /* plan D5: the bus's own envelope (seq, type, at) is written after
           the payload, so a payload field of the same name cannot replace it */
        const event = {
            run_id: this.context.resolve(payload, "run_id"),
            turn_id: this.context.resolve(payload, "turn_id"),
            scope: this.context.resolve(payload, "scope"),
            iteration: this.context.resolve(payload, "iteration"),
            ...payload,
            seq: this.sequence,
            type,
            at: this.clock.now()
        };

        /* Only a scoped event carries project_id, preserving legacy shape. */
        if (scoped) {
            event.project_id =
                Object.prototype.hasOwnProperty.call(payload, "project_id")
                    ? payload.project_id
                    : scoped.project_id;
        }

        this.validator.validate(event);
        /* a live-only event is not a business event: nothing stores it */
        this.deliver(TRANSIENT_EVENT_TYPES.has(type) ? "transient" : "event", event);
        this.deliver(type, event);
        return event;
    }


    /*
    | Plan D5: each listener runs on its own. One that throws is reported to
    | the log; the other listeners still get the event and the code that
    | emitted it carries on.
    */
    deliver(name, event) {

        /* rawListeners: a once() listener is removed as it runs */
        for (const listener of this.bus.rawListeners(name)) {
            try {
                listener.call(this.bus, event);
            } catch (error) {
                this.reportListenerError(name, event, error);
            }
        }
    }


    reportListenerError(name, event, error) {

        try {
            /* required here: the log store reads settings, which emit events */
            require("../runtime/LogStore").logs.error("events", `a "${name}" listener failed: ${error && error.message}`, {
                event_type: event.type,
                seq: event.seq,
                stack: error && error.stack ? String(error.stack).slice(0, 2000) : null
            });
        } catch {
            /* the log store itself is unavailable: nothing else to tell */
        }
    }


    resetSequence() {
        this.sequence = 0;
    }


    aggregateMetadata(event) {
        return this.projector.aggregateMetadata(event);
    }


    visibleOnProjectStream(event, projectId) {
        return this.projector.visibleOnProjectStream(event, projectId);
    }


    project(event, options) {
        return this.projector.project(event, options);
    }


    redact(event, options) {
        return this.redactor.redactEvent(event, options);
    }


    redactForLog(event) {
        return this.redactor.redactForLog(event);
    }
}


module.exports = {
    EventBus
};
