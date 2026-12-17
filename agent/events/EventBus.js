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

const correlationId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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
            ...payload,
            seq: this.sequence,
            type,
            at: this.clock.now()
        };

        /* Correlation: the payload's own run/turn/scope/iteration wins, but
           an explicit null is not a value — a caller whose narrower context
           passes `iteration: null` (a hook's graph, for example) must not
           detach the event from the iteration the bus is running, or the
           console groups every step of the turn under one execution key. */
        for (const key of ["run_id", "turn_id", "scope", "iteration"]) {
            if (event[key] === null || event[key] === undefined) {
                event[key] = this.context.resolve({}, key);
            }
        }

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
    | Plan D5: report synchronous throws and asynchronous rejections without
    | waiting for the listener. The next listener and the emitter keep going.
    | A local failure does not re-emit the business event.
    */
    deliver(name, event) {

        /* rawListeners: a once() listener is removed as it runs */
        for (const listener of this.bus.rawListeners(name)) {
            try {
                const result = listener.call(this.bus, event);
                if (result != null && typeof result.then === "function") {
                    void Promise.resolve(result).catch(error => this.reportListenerError(name, event, error));
                }
            } catch (error) {
                this.reportListenerError(name, event, error);
            }
        }
    }


    reportListenerError(name, event, error) {

        try {
            /* required here: the log store reads settings, which emit events */
            const scope = {};
            for (const field of ["run_id", "turn_id"]) {
                if (typeof event[field] === "string" && correlationId.test(event[field])) scope[field] = event[field];
            }
            require("../runtime/LogStore").logs.error("events", `a "${name}" listener failed: ${error && error.message}`, {
                event_type: event.type,
                seq: event.seq,
                ...scope,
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
